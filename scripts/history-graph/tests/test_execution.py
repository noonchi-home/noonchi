import base64
import hashlib
import sys
import unittest
from copy import deepcopy
from pathlib import Path
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from graph_store import Graph
from execution import load_execution


def event(i, t, kind, data, subject=None):
    return SimpleNamespace(id=i, at_ms=t, kind=kind, data=data, subject=subject, basis="fixture-segment")


class ExecutionTest(unittest.TestCase):
    def setUp(self):
        self.g = Graph(dict(home="h", session="s", take="sample", segment="clip"))
        self.decision = "userfsm-" + base64.urlsafe_b64encode(
            hashlib.sha256(b'["act","drinking ongoing@10",20]').digest()
        ).decode().rstrip("=")
        self.action = self.g.node("UserTransition", "5:0", kind="action", action="clear cup")
        self.judge = self.g.node("UserJudgment", "5", observed_ms=24)
        self.g.node("UserJudgment", "1", observed_ms=10)
        self.g.node("UserJudgment", "15", observed_ms=25)
        self.events = [
            event(1, 10, "userfsm", dict(state="drinking ongoing", observed_ms=10, happened=[])),
            event(3, 25, "decision", dict(seq=24, status="valid", memory_version=3), self.decision),
            event(
                5,
                24,
                "userfsm",
                dict(
                    state="drinking done",
                    observed_ms=24,
                    happened=[dict(t=20, kind="action", action="clear cup", trigger="Timeout")],
                ),
            ),
            event(
                6,
                27,
                "plan",
                dict(
                    revision=1,
                    status="planned",
                    steps=[dict(id="s1", kind="move", status="pending", label="table")],
                ),
                "p",
            ),
            event(
                7,
                28,
                "household",
                dict(
                    event="agent_trace",
                    row=dict(
                        id="prep",
                        rev=1,
                        name="prepare",
                        kind="AGENT",
                        state="done",
                        activity_id="activity",
                        refs={},
                    ),
                ),
            ),
            self.trace(8, 1, "pending", "prep"),
            self.trace(9, 2, "done", "absent"),
            event(12, 36, "robot", dict(state="run", step=dict(plan_id="p", number=1, label="table")), "p"),
            event(13, 38, "robot", dict(state="idle", step=None)),
            event(15, 25, "userfsm", dict(state="other", observed_ms=25, happened=[])),
            event(17, 40, "execution", dict(state="done"), "p"),
        ]

    def trace(self, i, rev, state, cause):
        return event(
            i,
            30 + rev,
            "household",
            dict(
                event="agent_trace",
                row=dict(
                    id="move",
                    rev=rev,
                    kind="EXECUTION",
                    name="move",
                    state=state,
                    activity_id="activity",
                    cause_id=cause,
                    refs=dict(plan_id="p", step_id="s1", decision_id=self.decision),
                ),
            ),
        )

    def load(self):
        load_execution(self.g, SimpleNamespace(events=self.events))
        self.g.validate()

    def targets(self, src, relation):
        return {e["target"] for e in self.g.edges.values() if e["source"] == src and e["type"] == relation}

    def test_robot_move_links_plan_number_recorded_refs_and_verified_action(self):
        self.load()
        g = self.g
        robot = g.key("RobotStateSample", "12")
        step = g.key("PlanStep", "s1")
        rev = g.key("TraceRevision", "8")
        decision = g.key("Decision", self.decision)
        self.assertEqual(self.targets(robot, "FOR_STEP"), {step})
        self.assertEqual(self.targets(rev, "REFERS_TO_STEP"), {step})
        self.assertEqual(self.targets(rev, "REFERS_TO_DECISION"), {decision})
        self.assertEqual(self.targets(decision, "DERIVED_FROM_ACTION"), {self.action})
        self.assertEqual(g.nodes[decision]["props"]["version_namespace"], "userfsm")
        self.assertEqual(g.nodes[step]["props"]["kind"], "move")
        self.assertEqual(self.targets(robot, "LAST_RECORDED_USER_JUDGMENT"), {self.judge})
        self.assertFalse(self.targets(g.key("RobotStateSample", "13"), "FOR_STEP"))
        before = deepcopy((g.nodes, g.edges))
        self.load()
        self.assertEqual(before, (g.nodes, g.edges))

    def test_unknown_cause_stays_unresolved_and_revisions_keep_distinct_causes(self):
        self.load()
        g = self.g
        row = g.key("TraceRow", "move")
        self.assertEqual(
            self.targets(row, "HAS_REVISION"), {g.key("TraceRevision", "8"), g.key("TraceRevision", "9")}
        )
        self.assertEqual(
            self.targets(g.key("TraceRevision", "8"), "RECORDS_CAUSE"), {g.key("TraceRow", "prep")}
        )
        last = g.key("TraceRevision", "9")
        self.assertEqual(g.nodes[last]["props"]["cause_id"], "absent")
        self.assertEqual(g.nodes[last]["props"]["cause_status"], "unresolved_in_segment")
        self.assertFalse(self.targets(last, "RECORDS_CAUSE"))
        self.assertFalse(self.targets(row, "RECORDS_CAUSE"))

    def test_reference_ids_do_not_stand_in_for_recorded_entities(self):
        extra = self.trace(18, 3, "done", "prep")
        extra.data["row"]["refs"] = dict(plan_id="outside-p", step_id="outside-s", decision_id="outside-d")
        self.events.append(extra)
        self.load()
        for kind, recorded, referenced in (
            ("Decision", self.decision, "outside-d"),
            ("Plan", "p", "outside-p"),
            ("PlanStep", "s1", "outside-s"),
        ):
            self.assertEqual(
                self.g.nodes[self.g.key(kind, recorded)]["props"].get("resolution"), "recorded"
            )
            self.assertEqual(
                self.g.nodes[self.g.key(kind, referenced)]["props"].get("resolution"), "reference_only"
            )
        self.load()

    def test_nearby_actions_do_not_prove_a_decision(self):
        self.events[1].data["seq"] = 23
        self.load()
        self.assertFalse(self.targets(self.g.key("Decision", self.decision), "DERIVED_FROM_ACTION"))

    def test_duplicate_eligible_actions_stay_ambiguous(self):
        self.events[2].data["happened"] *= 2
        self.g.node("UserTransition", "5:1", kind="action", action="clear cup")
        self.load()
        self.assertFalse(self.targets(self.g.key("Decision", self.decision), "DERIVED_FROM_ACTION"))

    def test_robot_cannot_use_a_future_step_revision_or_mismatched_label(self):
        self.events[3].at_ms = 39
        self.events.append(
            event(
                2,
                15,
                "plan",
                dict(
                    revision=1,
                    status="planned",
                    steps=[dict(id="other", kind="act", status="pending", label="pick")],
                ),
                "p",
            )
        )
        self.load()
        robot = self.g.key("RobotStateSample", "12")
        self.assertFalse(self.targets(robot, "FOR_STEP"))
        self.assertEqual(self.g.nodes[robot]["props"]["step_resolution"], "unresolved_in_segment")
