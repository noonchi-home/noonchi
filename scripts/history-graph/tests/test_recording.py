from pathlib import Path
import hashlib
import json
import shutil
import sqlite3
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from recording import load_recording, select_take


class MemoryGraph:
    root = "root"

    def __init__(self):
        self.nodes = {}
        self.edges = set()

    def node(self, label, local_id, **props):
        key = (label, str(local_id))
        self.nodes.setdefault(key, {}).update(props)
        return key

    def edge(self, src, kind, dst, **props):
        self.edges.add((src, kind, dst))


def delivery(topic, at, **data):
    return {"event": "node_delivery", "session": "fixture", "home_id": "flat",
            "seq": 0, "topic": topic, "issued_ms": at, "received_ms": at + 1,
            "from": "sensor", "to": "recorder", **data}


class RecordingTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.take = Path(self.tmp.name) / "08-6"
        self.runtime = self.take / "runtime/video-execution"
        ledger = self.runtime / "manual-sessions" / hashlib.sha256(b"fixture").hexdigest()
        ledger.mkdir(parents=True)
        self.db = ledger / "noonchi.db"
        self.sha = "a" * 64
        self.ref = "sha256:" + self.sha
        (self.take / "job.json").write_text(json.dumps({"session": "fixture", "home": "flat", "sha": self.sha}), encoding="utf-8")
        self.conn = sqlite3.connect(self.db)
        self.addCleanup(self.conn.close)
        self.conn.execute("create table events(id integer primary key, at_ms integer, kind text, subject text, data text)")
        self.relation = {"subject": "person", "relation": "mouth_on", "object": "cup", "place": "kitchen"}
        self.judgment = {"observed_ms": 1010, "state": "drinking ongoing",
                         "activities": {"drink": "drinking ongoing", "tv": "watching_tv ongoing"},
                         "trigger": "drinking started", "evidence": {**{k: v for k, v in self.relation.items() if k != "place"}, "change": "start"},
                         "happened": [{"kind": "move", "t": 1010, "from": "idle", "to": "drinking ongoing", "trigger": "drinking started"}]}
        self.add_scene(1, 1000, 0)
        self.add_scene(2, 1010, 10)
        for i, dest in [(3, "brain"), (4, "recorder")]:
            self.add(i, 1020+i, "household", delivery("/userfsm/happened", 1020, observed_ms=1010, to=dest,
                recording={"ref": self.ref, "offsetMs": 10}, userfsm={k:v for k,v in self.judgment.items() if k!="observed_ms"}))
        self.add(5, 1010, "userfsm", self.judgment)
        self.add_scene(6, 1030, 30)

    def add(self, i, t, kind, data):
        with self.conn:
            self.conn.execute("insert into events values (?,?,?,?,?)",
                              (i,t,kind,"fixture" if kind=="household" else None,json.dumps(data)))

    def add_scene(self, i, t, offset, sha=None):
        self.add(i, t+1, "household", delivery("/perception/scene", t, observed_ms=t, scene_kind="scene",
                 frame_id="f"+str(i), recording={"ref":sha or self.ref,"offsetMs":offset}, relations=[self.relation]))

    def test_sealed_wal_snapshot_is_read_without_creating_source_sidecars(self):
        from recording import read_db
        self.conn.execute("pragma journal_mode=wal")
        self.conn.execute("pragma wal_autocheckpoint=0")
        self.add_scene(7, 1050, 50)
        archive = Path(self.tmp.name) / "sealed"
        archive.mkdir()
        for suffix in ("", "-wal"):
            shutil.copyfile(str(self.db)+suffix, archive / ("events.db"+suffix))
        before = {p.name:p.read_bytes() for p in archive.iterdir()}
        with read_db(archive / "events.db") as conn:
            self.assertEqual(conn.execute("select max(id) from events").fetchone(), (7,))
        self.assertEqual(before, {p.name:p.read_bytes() for p in archive.iterdir()})

    def test_segment_keeps_selection_provenance_and_rejects_nonlocal_home(self):
        (self.take/"evidence.json").write_text(json.dumps({"startWall":990,"endWall":1100}),encoding="utf-8")
        graph = MemoryGraph()
        load_recording(graph, select_take(self.take))
        props = graph.nodes[("TakeSegment","segment")]
        self.assertEqual((props["media_sha"],props["start_ms"],props["end_ms"]), (self.sha,990,1100))
        self.assertEqual((props["start_basis"],props["end_basis"]),("evidence.json:startWall","evidence.json:endWall"))
        self.assertEqual(props["event_count"], 6)
        self.assertNotIn(str(self.take), str(props))
        for name in ("../outside", "..\\outside", "C:outside", "bad:stream", ".."):
            with self.subTest(name=name):
                (self.take/"job.json").write_text(json.dumps({"home":name,"session":"fixture","sha":self.sha}),encoding="utf-8")
                with self.assertRaisesRegex(ValueError, "home"):
                    select_take(self.take)

    def test_scope_separates_replayed_film_foreign_hash_and_late_frame(self):
        self.add_scene(7, 2000, 0)
        self.add(8, 2001, "household", delivery("/userfsm/happened", 2001, observed_ms=1010,
                 recording={"ref": self.ref,"offsetMs":10}, userfsm=self.judgment))
        self.add_scene(9, 2010, 10)
        self.add_scene(10, 3000, 0, "sha256:"+"b"*64)
        with self.assertRaises(ValueError):
            select_take(self.take, None)
        ctx = select_take(self.take, "delivery-7")
        self.assertEqual((ctx.home,ctx.session,ctx.take,ctx.segment),("flat","fixture","08-6","delivery-7"))
        self.assertEqual({e.id for e in ctx.events}, {7,9})
        with self.assertRaises(ValueError):
            select_take(self.take, "delivery-10")

    def test_observations_judgments_and_trigger_evidence_keep_distinct_provenance(self):
        self.add(7, 1040, "userfsm", {"observed_ms":1040,"state":"drinking done","trigger":"Timeout",
                 "happened":[{"kind":"action","t":1040,"trigger":"Timeout","action":"clear cup"}]})
        graph = MemoryGraph()
        load_recording(graph, select_take(self.take, None))
        first, timer = ("UserJudgment","5"), ("UserJudgment","7")
        self.assertEqual(len([x for x in graph.nodes if x[0]=="UserJudgment"]),2)
        self.assertEqual(graph.nodes[first]["state"],"drinking ongoing")
        self.assertIn((first,"HAS_EVENT",("UserTransition","5:0")), graph.edges)
        self.assertEqual({props["state"] for (label, _), props in graph.nodes.items() if label == "ActivityState"},
                         {"drinking ongoing", "watching_tv ongoing"})
        self.assertTrue(any(src==first and rel=="AT_RECORDED_FRAME" for src,rel,_ in graph.edges))
        self.assertFalse(any(src==timer and rel=="AT_RECORDED_FRAME" for src,rel,_ in graph.edges))
        self.assertTrue(any(src[0]=="Trigger" and rel=="SUPPORTED_BY" and dst[0]=="TriggerEvidence"
                            for src,rel,dst in graph.edges))
        self.assertEqual(graph.nodes[("ObservedRelation","2:0")]["predicate"],"mouth_on")
        self.assertFalse(any(src==timer and rel=="HAS_ACTIVE_STATE" for src,rel,_ in graph.edges))

    def test_exact_terms_instances_and_same_frame_evidence(self):
        self.add(7, 1040, "household", delivery("/world/state", 1040,
                 spatial={"objects":[{"id":"cup_1","cls":"cup"}]}))
        facts = [{"subject":"cup_1","relation":"empty","object":"none"},
                 {"subject":"person","relation":"holding","object":"cup_1"}]
        self.add(8, 1050, "household", delivery("/perception/scene", 1050, scene_kind="scene",
                 frame_id="f8", observed_ms=1050, recording={"ref":self.ref,"offsetMs":50}, relations=facts))
        graph = MemoryGraph()
        load_recording(graph, select_take(self.take))
        generic, attribute, held = [("ObservedRelation", key) for key in ("2:0","8:0","8:1")]
        self.assertIn((generic,"OBJECT_TERM",("EntityTerm","cup")), graph.edges)
        self.assertNotIn((generic,"OBJECT_INSTANCE",("SceneObject","cup_1")), graph.edges)
        self.assertIn((attribute,"SUBJECT_INSTANCE",("SceneObject","cup_1")), graph.edges)
        self.assertIn((held,"OBJECT_INSTANCE",("SceneObject","cup_1")), graph.edges)
        self.assertNotIn(("EntityTerm","none"), graph.nodes)
        self.assertIn((("TriggerEvidence","5"),"MATCHES_RECORDED_RELATION",generic),graph.edges)

    def test_ended_missing_and_ambiguous_evidence_do_not_link_a_positive_fact(self):
        for i, (t, change, obj) in enumerate(((1010,"end","cup"), (1030,"start","unknown"), (1000,"start","cup")), 7):
            data = {**self.judgment, "observed_ms":t, "evidence":{"subject":"person","relation":"mouth_on","object":obj,"change":change}}
            self.add(i,1040+i,"household",delivery("/userfsm/happened",1040+i, observed_ms=t,
                     userfsm={k:v for k,v in data.items() if k!="observed_ms"}, recording={"ref":self.ref,"offsetMs":t-1000}))
        self.add_scene(10,1000,0)
        graph = MemoryGraph()
        load_recording(graph, select_take(self.take))
        self.assertEqual([graph.nodes[("TriggerEvidence",str(i))]["scene_match"] for i in (7,8,9)],
                         ["reported_end","missing_relation","ambiguous_relation"])
        self.assertFalse(any(src in [("TriggerEvidence",str(i)) for i in (7,8,9)] and rel=="MATCHES_RECORDED_RELATION"
                             for src,rel,_ in graph.edges))


if __name__ == "__main__":
    unittest.main()
