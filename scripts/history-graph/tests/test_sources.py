import sys
import unittest
from pathlib import Path
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from graph_store import Graph, write_graph
from recording import Event
from ledger_index import index_records
from test_graph_store import Capture


class SourceIndexTest(unittest.TestCase):
    def test_indexes_unprojected_rows_and_links_typed_facts_by_source_key(self):
        graph = Graph(dict(home="h", session="s", take="a", segment="1"))
        events = (Event(1, 100, "household", "s", {"event":"photo"}, "journal_time_in_segment"),
                  Event(2, 101, "vlm", "frame", {}, "capture_time_in_segment"))
        result = graph.node("VlmResult", "2", event_id=2)
        decision = graph.node("Decision", "d", source_event_id=1)
        index_records(graph, SimpleNamespace(events=events))
        first, second = (graph.key("LedgerEvent", str(row.id)) for row in events)
        self.assertEqual(graph.nodes[first]["props"]["event_type"], "photo")
        self.assertEqual(graph.nodes[second]["props"]["segment_basis"], events[1].basis)
        self.assertEqual({(e["source"], e["target"]) for e in graph.edges.values()
                          if e["type"] == "FROM_LEDGER_EVENT"}, {(result, second), (decision, first)})

    def test_only_an_identical_public_catalog_connects_two_take_scopes(self):
        def catalog(take, source_hash):
            graph = Graph(dict(home="h", session="s", take=take, segment="1"))
            ref = graph.node("ReferenceCatalog", "rev", revision="rev", source_sha256={"vocab.ts": source_hash},
                             provenance="checkout_reference")
            graph.edge(graph.root, "HAS_REFERENCE_CATALOG", ref)
            client = Capture(graph.fingerprint())
            write_graph(client, graph)
            shared, = [s for s in client.calls[1] if "USES_SHARED_CATALOG" in s["statement"]]
            return shared["parameters"]["rows"][0]["catalog_id"]
        self.assertEqual(catalog("a", "hash1"), catalog("b", "hash1"))
        self.assertNotEqual(catalog("a", "hash1"), catalog("a", "hash2"))
