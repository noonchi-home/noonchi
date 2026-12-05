"""Index every selected SQLite row and connect typed projections to their exact source."""


def index_records(graph, ctx):
    projections = list(graph.nodes.values())
    records = {}
    for row in ctx.events:
        record = graph.node("LedgerEvent", str(row.id), event_id=row.id, kind=row.kind,
                            event_type=row.data.get("event"), at_ms=row.at_ms, subject=row.subject,
                            source="noonchi.db/events", segment_basis=row.basis)
        graph.edge(graph.root, "CONTAINS_RECORD", record)
        records[row.id] = record
    for node in projections:
        props = node["props"]
        record = records.get(props.get("source_event_id", props.get("event_id")))
        if record is not None:
            graph.edge(node["id"], "FROM_LEDGER_EVENT", record)
