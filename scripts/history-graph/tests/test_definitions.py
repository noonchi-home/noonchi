import json
import sqlite3
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from definitions import load_definitions
from graph_store import Graph


class DefinitionTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.runtime = Path(self.temp.name)
        self.scope = dict(home="h", session="s", take="take-a", segment="seg")
        self.ctx = SimpleNamespace(runtime=self.runtime, **self.scope)
        self.g = Graph(self.scope)

    def edges(self, source, kind):
        return [self.g.nodes[e["target"]] for e in self.g.edges.values()
                if e["source"] == source and e["type"] == kind]

    def test_versions_and_exact_vs_candidate_links(self):
        db = sqlite3.connect(self.runtime / "userfsm.db")
        db.execute("create table userfsm_versions(home,version,body)")
        for home, version, at, timer in [("h", 1, 100, 10), ("h", 2, 300, 16), ("other", 9, 150, 99)]:
            body = {"version": version, "day": version, "atMs": at, "fsm": {"states": [
                {"id": "drink", "timerSec": timer, "next": [{"on": ["Timeout"], "when": ["tv on"],
                     "to": "done", "action": "clear cup"}]}, {"id": "done", "next": []}]}}
            db.execute("insert into userfsm_versions values(?,?,?)", (home, version, json.dumps(body)))
        db.commit()
        db.close()
        transition = self.g.node("UserTransition", "5:0", from_state="drink", to_state="done",
                                 trigger="Timeout", observed_ms=200)
        d = self.g.node("Decision", "decision", memory_version=2, version_namespace="userfsm")
        unknown = self.g.node("Decision", "unknown", memory_version=2)
        lost = self.g.node("Decision", "lost", memory_version=9, version_namespace="userfsm")
        load_definitions(self.g, self.ctx)
        versions = [n["props"]["version"] for n in self.g.nodes.values() if n["label"] == "UserFSMVersion"]
        self.assertEqual(sorted(versions), [1, 2])
        candidates = self.edges(transition, "MATCHES_RULE_CANDIDATE")
        self.assertEqual([(r["props"]["version"], r["props"]["when_all"]) for r in candidates], [(1, ["tv on"])])
        self.assertEqual([n["props"]["version"] for n in self.edges(d, "RECORDED_USER_FSM_VERSION")], [2])
        self.assertFalse(self.edges(unknown, "RECORDED_USER_FSM_VERSION"))
        self.assertEqual(self.g.nodes[lost]["props"]["user_fsm_version_resolution"], "missing_in_archive")
        self.assertFalse(self.edges(lost, "RECORDED_USER_FSM_VERSION"))

    def test_reference_catalog_connects_observations_and_reports_missing_archival_definitions(self):
        rel = self.g.node("ObservedRelation", "2:0", predicate="holding", subject="person", object="cup_1")
        attr = self.g.node("ObservedRelation", "2:1", predicate="has_contents", subject="cup_1", object="none")
        term = self.g.node("EntityTerm", "cup", name="cup")
        unknown = self.g.node("EntityTerm", "d9", name="d9")
        cup = self.g.node("SceneObject", "cup_1", object_id="cup_1", cls="cup")
        robot = self.g.node("RobotStateSample", 3, state="move")
        load_definitions(self.g, self.ctx)
        self.assertEqual(self.edges(rel, "MATCHES_PREDICATE")[0]["props"]["name"], "holding")
        self.assertEqual(self.edges(attr, "MATCHES_VALUE")[0]["props"]["name"], "has_contents")
        self.assertEqual(self.edges(cup, "MATCHES_CLASS")[0]["props"]["name"], "cup")
        self.assertEqual(self.edges(term, "MATCHES_CLASS_TERM")[0]["props"]["name"], "cup")
        self.assertFalse(self.edges(term, "MATCHES_HOME_OBJECT_ID"))
        self.assertEqual(self.g.nodes[unknown]["props"]["class_resolution"], "unresolved")
        self.assertEqual(self.edges(robot, "MATCHES_REFERENCE_STATE")[0]["props"]["name"], "move")
        gaps = {n["props"]["field"] for n in self.g.nodes.values() if n["label"] == "MissingDefinition"}
        self.assertTrue({"robot_fsm_recorded_version", "userfsm_versions"} <= gaps)
