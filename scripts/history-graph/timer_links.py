"""Relate a Timeout to its recorded timer start when the archive identifies it."""


def deadlines(judgment):
    per_activity = judgment.get("timer_ends")
    if isinstance(per_activity, dict):
        return {owner: end for owner, end in per_activity.items() if type(end) is int}
    end = judgment.get("timer_end_ms")
    activities = judgment.get("activities") or {}
    if type(end) is int and len(activities) <= 1:
        return {next(iter(activities), None): end}
    return {}


def one_owner(owners, activity):
    candidates = [owner for owner in owners if activity is None or owner == activity]
    return candidates if len(candidates) == 1 else []


def link_timers(graph, ctx):
    starts = {}
    previous = {}
    for event in ctx.events:
        if event.kind == "userfsm":
            judgment = event.data
        elif event.data.get("topic") == "/userfsm/happened" and graph.key("UserJudgment", str(event.id)) in graph.nodes:
            judgment = event.data["userfsm"]
        else:
            continue
        current = deadlines(judgment)
        for index, change in enumerate(judgment.get("happened", [])):
            kind = change.get("kind")
            at = change.get("t")
            activity = change.get("activity")
            transition = graph.key("UserTransition", f"{event.id}:{index}")
            if change.get("trigger") == "Timeout" and kind in ("move", "action") and type(at) is int:
                due = [owner for owner, end in previous.items() if end == at]
                for owner in one_owner(due, activity):
                    if owner in starts and starts[owner][1] == at:
                        graph.edge(transition, "EXPIRES_TIMER_STARTED_BY", starts[owner][0],
                                   deadline_ms=at, activity=owner,
                                   basis="uninterrupted recorded timer deadline equals Timeout event time")
            if kind == "timer_stop":
                if activity is None:
                    starts.clear()
                else:
                    starts.pop(activity, None)
            elif kind == "timer_start":
                owners = one_owner(current, activity)
                if not owners:
                    # An unnamed restart among several timers invalidates an earlier attribution.
                    if activity is None:
                        starts.clear()
                    else:
                        starts.pop(activity, None)
                for owner in owners:
                    if type(at) is int and current[owner] > at:
                        starts[owner] = (transition, current[owner])
                    else:
                        starts.pop(owner, None)
        starts = {owner: start for owner, start in starts.items() if current.get(owner) == start[1]}
        previous = current
