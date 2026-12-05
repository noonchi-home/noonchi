import io
import hashlib
import json
import sqlite3
import sys
import tempfile
import unittest
from contextlib import closing, redirect_stdout
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from import_history import main


class ImportTest(unittest.TestCase):
    def test_dry_run_separates_copied_takes_and_repeats_without_neo4j(self):
        def run(path):
            out = io.StringIO()
            with redirect_stdout(out), patch("import_history.Neo4jHTTP", side_effect=AssertionError("offline")):
                main(["import", "--take-dir", str(path), "--dry-run"])
            return json.loads(out.getvalue())

        with tempfile.TemporaryDirectory() as directory:
            summaries = []
            for name in ("08-6", "09-4"):
                take = Path(directory) / name
                sha = "a" * 64
                db_dir = take / "runtime/video-execution/manual-sessions" / hashlib.sha256(b"s").hexdigest()
                db_dir.mkdir(parents=True)
                (take / "job.json").write_text(json.dumps({"home": "h", "session": "s", "sha": sha}))
                payload = {"event": "node_delivery", "session": "s", "home_id": "h", "seq": 1,
                           "topic": "/perception/scene", "scene_kind": "scene", "frame_id": "f",
                           "observed_ms": 1000, "recording": {"ref": "sha256:" + sha, "offsetMs": 0},
                           "relations": [{"subject": "person", "relation": "mouth_on", "object": "cup"}]}
                with closing(sqlite3.connect(db_dir / "noonchi.db")) as conn:
                    conn.execute("CREATE TABLE events(id INTEGER PRIMARY KEY, at_ms, kind, subject, data)")
                    conn.execute("INSERT INTO events VALUES(1, 1000, 'household', 's', ?)", (json.dumps(payload),))
                    conn.commit()
                first = run(take)
                self.assertEqual(first, run(take))
                self.assertEqual(first["scope"], dict(home="h", session="s", take=name, segment="delivery-1"))
                self.assertEqual(first["node_labels"]["ObservedRelation"], 1)
                self.assertGreater(first["node_labels"]["MissingDefinition"], 0)
                summaries.append(first)
            self.assertNotEqual(summaries[0]["scope_id"], summaries[1]["scope_id"])


class QueryTest(unittest.TestCase):
    def test_saved_scope_queries_need_no_local_archive(self):
        for query in ("why-move", "drink-tv"):
            with self.subTest(query=query), patch("import_history.Neo4jHTTP") as http:
                http.return_value.commit.return_value = [
                    {"columns": ["segments"], "data": [{"row": [1]}]},
                    {"columns": ["evidence"], "data": [{"row": ["sample"]}]},
                ]
                output = io.StringIO()
                with redirect_stdout(output):
                    main(["query", query, "--scope-id", "f" * 64])
                self.assertEqual(json.loads(output.getvalue())["rows"], [{"evidence": "sample"}])
                for stmt in http.return_value.commit.call_args.args[0]:
                    self.assertEqual(stmt["parameters"], {"scope_id": "f" * 64})
                    self.assertIn("$scope_id", stmt["statement"])

    def test_unknown_scope_is_distinct_from_zero_evidence(self):
        with patch("import_history.Neo4jHTTP") as http:
            http.return_value.commit.return_value = [
                {"columns": ["segments"], "data": [{"row": [0]}]},
                {"columns": [], "data": []},
            ]
            with self.assertRaisesRegex(ValueError, "not imported"):
                main(["query", "why-move", "--scope-id", "0" * 64])
