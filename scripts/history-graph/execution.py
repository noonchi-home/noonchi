"""Import scoped noonchi.events rows using recorder identifiers and explicit evidence."""

import base64
import hashlib
import json
from bisect import bisect_right
from collections import defaultdict


def fields(data, *names):
    return {name: data[name] for name in names if data.get(name) is not None}


def historical_node(g, label, ev, **props):
    key = g.node(
        label,
        str(ev.id),
        event_id=ev.id,
        at_ms=ev.at_ms,
        source="noonchi.db/events",
        segment_basis=ev.basis,
        **props,
    )
    g.edge(g.root, "HAS_HISTORY", key, basis="scoped_event")
    return key


def attempt_node(g, value):
    names = ("boot", "homeEpoch", "attemptId", "gen")
    if not isinstance(value, dict) or any(value.get(n) is None for n in names):
        return None
    return g.node("Attempt", [value[n] for n in names], **fields(value, *names))


def plan_history(g, events):
    snapshots = defaultdict(list)
    step_kinds = defaultdict(set)
    for ev in events:
        if ev.kind != "plan" or not ev.subject:
            continue
        p = ev.data
        plan = g.node("Plan", ev.subject, plan_id=ev.subject, resolution="recorded")
        rev = historical_node(g, "PlanRevision", ev, **fields(p, "revision", "status"))
        g.edge(plan, "HAS_REVISION", rev, basis="events.subject")
        steps = []
        for number, item in enumerate(p.get("steps", []), 1):
            step_id = item["id"]
            step = g.node("PlanStep", step_id, step_id=step_id, resolution="recorded")
            g.edge(
                rev,
                "INCLUDES_STEP",
                step,
                number=number,
                step_kind=item.get("kind"),
                **fields(item, "label", "status"),
                basis="data.steps[]",
            )
            # Order is recorded by the position in this revision. It does not imply a dependency.
            steps.append((step_id, item.get("label")))
            if item.get("kind"):
                step_kinds[step_id].add(item["kind"])
        snapshots[ev.subject].append((ev.at_ms, ev.id, steps))
    for versions in snapshots.values():
        versions.sort()
    for step_id, kinds in step_kinds.items():
        if len(kinds) == 1:
            g.node("PlanStep", step_id, kind=next(iter(kinds)))
    return snapshots


def candidate_actions(events):
    """Recompute only keys that the recorded clear-cup action producer can issue."""
    candidates = defaultdict(list)
    episodes = set()
    for ev in events:
        if ev.kind != "userfsm":
            continue
        j = ev.data
        happened = j.get("happened", [])
        for index, h in enumerate(happened):
            t = h.get("t")
            if not isinstance(t, int):
                continue
            if h.get("kind") in ("move", "align") and h.get("to"):
                episodes.add((h["to"], t))
            if h.get("kind") != "action" or h.get("action") != "clear cup":
                continue
            state = next(
                (v["from"] for v in happened[index + 1 :] if v.get("kind") != "action" and v.get("from")),
                j.get("state"),
            )
            for name, start_ms in episodes | {(state, t)}:
                if not name or start_ms > t:
                    continue
                episode = f"{name}@{start_ms}"
                serialized = json.dumps(["act", episode, t], ensure_ascii=False, separators=(",", ":"))
                binary = hashlib.sha256(serialized.encode("utf-8")).digest()
                decision_id = "userfsm-" + base64.urlsafe_b64encode(binary).decode("ascii").rstrip("=")
                candidates[(decision_id, j.get("observed_ms"))].append((f"{ev.id}:{index}", episode))
        if j.get("state") and isinstance(j.get("observed_ms"), int):
            episodes.add((j["state"], j["observed_ms"]))
    return candidates


def decisions(g, events):
    candidates = candidate_actions(events)
    for ev in events:
        if ev.kind != "decision" or not ev.subject:
            continue
        d = ev.data
        decision = g.node(
            "Decision",
            ev.subject,
            decision_id=ev.subject,
            resolution="recorded",
            source_event_id=ev.id,
            at_ms=ev.at_ms,
            segment_basis=ev.basis,
            source="noonchi.db/events",
            **fields(d, "status", "seq", "memory_version"),
        )
        g.edge(g.root, "HAS_HISTORY", decision, basis="scoped_event")
        matches = candidates.get((ev.subject, d.get("seq")), [])
        if len(matches) == 1:
            action_id, episode = matches[0]
            action = g.key("UserTransition", action_id)
            if action in g.nodes:
                g.edge(
                    decision,
                    "DERIVED_FROM_ACTION",
                    action,
                    basis="recomputed_id_and_seq",
                    episode=episode,
                    algorithm="src/brain/userfsm/exec.ts UserFsmAct.sendLate/idOf/record",
                )
                g.node(
                    "Decision", ev.subject, version_namespace="userfsm", action_link_status="verified_key"
                )
                continue
        g.node(
            "Decision",
            ev.subject,
            action_link_status="ambiguous" if len(matches) > 1 else "unresolved_in_segment",
        )


TRACE_IDS = {
    "decision_id": ("Decision", "REFERS_TO_DECISION"),
    "plan_id": ("Plan", "REFERS_TO_PLAN"),
    "step_id": ("PlanStep", "REFERS_TO_STEP"),
    "goal_id": ("GoalReference", "REFERS_TO_GOAL"),
    "request_id": ("RequestReference", "REFERS_TO_REQUEST"),
}


def trace_history(g, events):
    revisions = defaultdict(list)
    for ev in events:
        if ev.kind == "household" and ev.data.get("event") == "agent_trace":
            row = ev.data["row"]
            revisions[row["id"]].append((ev, row))
    for trace_id, recorded in revisions.items():
        _, latest = max(recorded, key=lambda pair: (pair[1]["rev"], pair[0].id))
        trace = g.node(
            "TraceRow",
            trace_id,
            trace_id=trace_id,
            **fields(latest, "name", "input", "output", "kind", "state", "rev"),
        )
        for ev, row in recorded:
            cause_id = row.get("cause_id")
            status = (
                ("recorded" if cause_id in revisions else "unresolved_in_segment")
                if cause_id
                else "not_recorded"
            )
            rev = historical_node(
                g,
                "TraceRevision",
                ev,
                trace_id=trace_id,
                **fields(
                    row,
                    "rev",
                    "kind",
                    "name",
                    "input",
                    "output",
                    "started_ms",
                    "ended_ms",
                    "state",
                    "activity_id",
                    "cause_id",
                    "retained",
                ),
                cause_status=status,
            )
            g.edge(trace, "HAS_REVISION", rev, basis="data.row.id")
            if row.get("activity_id"):
                activity = g.node("TraceActivity", row["activity_id"], activity_id=row["activity_id"])
                g.edge(rev, "IN_ACTIVITY", activity, basis="data.row.activity_id")
            if status == "recorded":
                cause = g.key("TraceRow", cause_id)
                g.edge(rev, "RECORDS_CAUSE", cause, basis="data.row.cause_id")
                if row is latest:
                    g.edge(trace, "RECORDS_CAUSE", cause, basis="latest_revision.cause_id")
            refs = row.get("refs", {})
            for name, (label, relation) in TRACE_IDS.items():
                if refs.get(name):
                    target = g.node(label, refs[name], **{name: refs[name]})
                    g.edge(rev, relation, target, basis=f"data.row.refs.{name}")
            if refs.get("object_id"):
                obj = g.key("SceneObject", refs["object_id"])
                resolved = obj in g.nodes
                g.node(
                    "TraceRevision",
                    str(ev.id),
                    object_id=refs["object_id"],
                    object_status="recorded" if resolved else "unresolved_in_segment",
                )
                if resolved:
                    g.edge(rev, "REFERS_TO_OBJECT", obj, basis="data.row.refs.object_id")
            attempt = attempt_node(g, refs.get("attempt"))
            if attempt:
                g.edge(rev, "REFERS_TO_ATTEMPT", attempt, basis="data.row.refs.attempt")
            if refs.get("evidence"):
                evidence = g.node(
                    "TraceEvidence",
                    str(ev.id),
                    **fields(refs["evidence"], "source", "subjectId", "originId", "observedMs"),
                )
                g.edge(rev, "CITES_EVIDENCE", evidence, basis="data.row.refs.evidence")


def robot_history(g, events, snapshots):
    previous = None
    judgments = []
    for ev in events:
        if ev.kind == "userfsm":
            judgment = g.key("UserJudgment", str(ev.id))
            if judgment in g.nodes and isinstance(ev.data.get("observed_ms"), int):
                judgments.append((ev.id, ev.data["observed_ms"], judgment))
        if ev.kind != "robot":
            continue
        r = ev.data
        step = r.get("step") or {}
        plan_id = step.get("plan_id")
        robot = historical_node(
            g,
            "RobotStateSample",
            ev,
            state=r["state"],
            since_ms=r.get("since_ms"),
            plan_id=plan_id,
            step_number=step.get("number"),
            step_label=step.get("label"),
        )
        if previous is not None:
            g.edge(previous, "NEXT_ROBOT_SAMPLE", robot, basis="scoped_sqlite_event_id_order")
        previous = robot
        prior = next((j for j in reversed(judgments) if j[1] <= ev.at_ms), None)
        if prior:
            g.edge(
                robot,
                "LAST_RECORDED_USER_JUDGMENT",
                prior[2],
                basis="prior_insert_and_observed_time",
                age_ms=ev.at_ms - prior[1],
                association="partial_temporal_context",
            )
        if not plan_id:
            continue
        g.edge(robot, "FOR_PLAN", g.node("Plan", plan_id, plan_id=plan_id), basis="data.step.plan_id")
        versions = snapshots.get(plan_id, [])
        pos = bisect_right(versions, (ev.at_ms, ev.id), key=lambda s: s[:2])
        number = step.get("number")
        if pos and isinstance(number, int) and 1 <= number <= len(versions[pos - 1][2]):
            _, source_id, steps = versions[pos - 1]
            step_id, label = steps[number - 1]
            if label == step.get("label"):
                g.edge(
                    robot,
                    "FOR_STEP",
                    g.key("PlanStep", step_id),
                    basis="plan_id_ordinal_and_label",
                    plan_revision_event_id=source_id,
                )
                continue
        g.node("RobotStateSample", str(ev.id), step_resolution="unresolved_in_segment")


def execution_records(g, events):
    for ev in events:
        d = ev.data
        if ev.kind == "execution" and ev.subject:
            mark = historical_node(g, "ExecutionEvent", ev, **fields(d, "state", "reason"))
            g.edge(mark, "FOR_PLAN", g.node("Plan", ev.subject, plan_id=ev.subject), basis="events.subject")
        if ev.kind == "assistance_outcome":
            mark = historical_node(
                g,
                "AssistanceOutcome",
                ev,
                **fields(d, "action", "execution", "reaction", "startedMs", "endedMs"),
            )
            attempt = attempt_node(g, d.get("key"))
            if attempt:
                g.edge(mark, "REFERS_TO_ATTEMPT", attempt, basis="data.key")
        if d.get("event") != "node_delivery":
            continue
        delivery = g.key("NodeDelivery", str(ev.id))
        if delivery not in g.nodes:
            continue
        topic = d.get("topic")
        task = d.get("task_id")
        if task and topic in ("/brain/decision", "/manager/order"):
            target = g.node("Decision", task, decision_id=task)
            g.edge(delivery, "REFERS_TO_DECISION", target, basis=f"{topic} task_id")
        elif task and g.key("Plan", task) in g.nodes:
            g.edge(delivery, "REFERS_TO_PLAN", g.key("Plan", task), basis="task_id_equals_recorded_plan_id")
        if d.get("step_id") and g.key("PlanStep", d["step_id"]) in g.nodes:
            g.edge(delivery, "REFERS_TO_STEP", g.key("PlanStep", d["step_id"]), basis="data.step_id")


def load_execution(g, ctx):
    events = sorted(ctx.events, key=lambda ev: ev.id)
    plans = plan_history(g, events)
    decisions(g, events)
    trace_history(g, events)
    robot_history(g, events, plans)
    execution_records(g, events)
    for node in g.nodes.values():
        if node["label"] in ("Decision", "Plan", "PlanStep") and "resolution" not in node["props"]:
            g.node(node["label"], node["local_id"], resolution="reference_only")
