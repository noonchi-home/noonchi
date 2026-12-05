import json
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from graph_store import Graph, Neo4jHTTP, write_graph


def fixture(take="08-6", segment="one", reverse=False):
    graph = Graph(dict(home="home", session="session", take=take, segment=segment))
    records = [("move", 10), ("idle", 20)]
    for state, event_id in reversed(records) if reverse else records:
        node = graph.node("RobotStateSample", event_id, state=state, event_id=event_id)
        graph.edge(graph.root, "HAS_SAMPLE", node, basis="recorded")
    return graph


class Capture:
    def __init__(self, digest):
        self.calls = []
        self.digest = digest

    def commit(self, statements):
        self.calls.append(statements)
        return [{"columns": ["digest"], "data": [{"row": [self.digest]}]}] if len(self.calls) > 1 else []


class GraphStoreTest(unittest.TestCase):
    def test_stable_scoped_keys_and_fingerprint(self):
        graph = fixture()
        self.assertEqual(graph.nodes, fixture(reverse=True).nodes)
        self.assertEqual(graph.fingerprint(), fixture(reverse=True).fingerprint())
        self.assertFalse(graph.nodes.keys() & fixture("09-4").nodes.keys())
        self.assertFalse(graph.nodes.keys() & fixture(segment="two").nodes.keys())
        sample = graph.node("RobotStateSample", 10, state="move", event_id=10)
        graph.edge(graph.root, "HAS_SAMPLE", sample, basis="recorded")
        self.assertEqual(len(graph.edges), 2)
        self.assertEqual(graph.fingerprint(), fixture().fingerprint())

    def test_no_cross_scope_or_unresolved_links_are_sent(self):
        graph = fixture()
        graph.edge(graph.root, "HAS_SAMPLE", fixture("other").root)
        with self.assertRaisesRegex(ValueError, "endpoint"):
            write_graph(Capture(None), graph)
        with self.assertRaisesRegex(ValueError, "identifier"):
            graph.node("Invalid Label", 1)

    def test_source_property_names_can_match_structural_terms(self):
        graph = fixture()
        node = graph.node("ObjectDefinition", "cup", label="cup")
        edge = graph.edge(graph.root, "HAS_OBJECT", node, source="catalog", kind="recorded")
        self.assertEqual(graph.nodes[node]["props"]["label"], "cup")
        self.assertEqual(graph.edges[edge]["props"]["source"], "catalog")

    def test_one_atomic_data_commit_with_parameterized_nodes_then_edges(self):
        graph = fixture()
        secret = "SENSITIVE-FIXTURE-CONTENT"
        graph.node("Evidence", "file", nested={"content": secret})
        sink = Capture(graph.fingerprint())
        write_graph(sink, graph)
        self.assertEqual(len(sink.calls), 2)
        schema, data = sink.calls
        self.assertIn("IS UNIQUE", schema[0]["statement"])
        self.assertIn("ON CREATE SET", data[0]["statement"])
        self.assertTrue(all("history_digest" in st["statement"] for st in data))
        self.assertTrue(all(secret not in st["statement"] for st in data))
        self.assertIn(secret, json.dumps(data))
        self.assertIn("HAS_SAMPLE", data[-1]["statement"])
        with self.assertRaisesRegex(ValueError, "fingerprint"):
            write_graph(Capture("different"), graph)

    def test_transaction_errors_are_not_successful_writes(self):
        client = Neo4jHTTP("http://localhost:7474", "neo4j", "tester", "secret")
        with patch("graph_store.urlopen") as call:
            call.return_value.__enter__.return_value.read.return_value = json.dumps({
                "results": [], "errors": [{"code": "Neo.ClientError.Test", "message": "fixture"}]
            }).encode()
            with self.assertRaisesRegex(RuntimeError, "Neo.ClientError.Test"):
                client.commit([{"statement": "RETURN 1"}])
        req = call.call_args.args[0]
        self.assertEqual(req.full_url, "http://localhost:7474/db/neo4j/tx/commit")
        self.assertTrue(req.get_header("Authorization").startswith("Basic "))
        self.assertEqual(json.loads(req.data)["statements"], [{"statement": "RETURN 1"}])
