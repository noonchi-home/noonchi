import sys
import unittest
from pathlib import Path
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from graph_store import Graph
from timer_links import link_timers


def links(*judgments):
    graph = Graph(dict(home="h", session="s", take="t", segment="first"))
    rows = []
    for event_id, judgment in enumerate(judgments, 1):
        rows.append(SimpleNamespace(id=event_id, kind="userfsm", data=judgment))
        for index, _ in enumerate(judgment.get("happened", [])):
            graph.node("UserTransition", f"{event_id}:{index}")
    link_timers(graph, SimpleNamespace(events=rows))
    return {(graph.nodes[e["source"]]["local_id"], graph.nodes[e["target"]]["local_id"])
            for e in graph.edges.values() if e["type"] == "EXPIRES_TIMER_STARTED_BY"}


class TimerLinksTest(unittest.TestCase):
    start = {"kind":"timer_start", "trigger":"left seat(chair)", "t":10}
    fire = {"kind":"action", "trigger":"Timeout", "action":"clear cup", "t":30}

    def test_matches_recorded_deadline_even_when_capture_time_is_later(self):
        self.assertEqual(links(
            {"happened":[self.start], "timer_end_ms":30},
            {"happened":[], "timer_end_ms":30},
            {"happened":[self.fire], "observed_ms":35}), {("3:0","1:0")})

    def test_missing_changed_or_cancelled_deadlines_do_not_prove_a_match(self):
        for intermediate in ({}, {"timer_end_ms":29},
                             {"timer_end_ms":30, "happened":[{"kind":"timer_stop","t":21}]}):
            with self.subTest(intermediate=intermediate):
                self.assertEqual(links({"happened":[self.start],"timer_end_ms":30},
                                       intermediate, {"happened":[self.fire]}), set())
        self.assertEqual(links({"happened":[self.start],"timer_end_ms":30},
                               {"happened":[{**self.fire,"t":31}]}), set())

    def test_same_deadline_uses_activity_or_leaves_unknown(self):
        both = {"timer_ends":{"drinking":30,"watching_tv":30}, "happened":[
            {**self.start,"activity":"drinking"}, {**self.start,"activity":"watching_tv"}]}
        self.assertEqual(links(both,{"happened":[self.fire]}),set())
        self.assertEqual(links(both,{"happened":[{**self.fire,"activity":"drinking"}]}),{("2:0","1:0")})

    def test_restarted_timer_owns_the_later_expiration(self):
        self.assertEqual(links(
            {"happened":[self.start],"timer_end_ms":30},
            {"happened":[{"kind":"timer_stop","t":15}]},
            {"happened":[{**self.start,"t":17}],"timer_end_ms":30},
            {"happened":[self.fire]}), {("4:0","3:0")})
