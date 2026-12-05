"""Offline archive importer. Run with --help for commands."""

import argparse
import json
import os
import re
import sqlite3
import sys
from pathlib import Path

from graph_store import Graph, Neo4jHTTP, write_graph


def take_scope(ctx):
    return dict(home=ctx.home, session=ctx.session, take=ctx.take, segment=ctx.segment)


def build_graph(ctx):
    from recording import load_recording
    from timer_links import link_timers
    from execution import load_execution
    from definitions import load_definitions
    from ledger_index import index_records

    graph = Graph(take_scope(ctx))
    load_recording(graph, ctx)
    link_timers(graph, ctx)
    load_execution(graph, ctx)
    load_definitions(graph, ctx)
    index_records(graph, ctx)
    return graph


def arguments(argv):
    parser = argparse.ArgumentParser(description="Import or query a scoped offline history in Neo4j 5.")
    commands = parser.add_subparsers(dest="command", required=True)
    load = commands.add_parser("import", help="Read job.json and the archived SQLite copies")
    load.add_argument("--take-dir", type=Path, required=True)
    load.add_argument("--dry-run", action="store_true", help="Validate and count the graph without contacting Neo4j")
    query = commands.add_parser("query", help="Run a read-only evidence query")
    query.add_argument("name", choices=["why-move", "drink-tv"])
    scope = query.add_mutually_exclusive_group(required=True)
    scope.add_argument("--scope-id", help="The scope_id printed by an import or dry run")
    scope.add_argument("--take-dir", type=Path)
    for sub in (load, query):
        sub.add_argument("--segment", help="Archive delivery anchor, e.g. delivery-13, with --take-dir")
        sub.add_argument("--url", default=os.environ.get("NEO4J_HTTP_URL", "http://localhost:7474"))
        sub.add_argument("--database", default=os.environ.get("NEO4J_DATABASE", "neo4j"))
        sub.add_argument("--user", default=os.environ.get("NEO4J_USER", "neo4j"))
    return parser.parse_args(argv)


def main(argv=None):
    args = arguments(argv)
    ctx = None
    if args.take_dir:
        from recording import select_take
        ctx = select_take(args.take_dir.resolve(), args.segment)
    elif args.segment:
        raise ValueError("--segment requires --take-dir")
    if args.command == "import":
        graph = build_graph(ctx)
        result = graph.summary()
        if not args.dry_run:
            client = Neo4jHTTP(args.url, args.database, args.user, os.environ.get("NEO4J_PASSWORD"))
            write_graph(client, graph)
        result["mode"] = "dry-run" if args.dry_run else "import"
    else:
        scope_id = Graph(take_scope(ctx)).root if ctx else args.scope_id
        if not re.fullmatch("[0-9a-f]{64}", scope_id):
            raise ValueError("--scope-id must be the 64-digit hexadecimal import identity")
        cypher = (Path(__file__).with_name("queries") / (args.name + ".cypher")).read_text(encoding="utf-8")
        params = {"scope_id": scope_id}
        client = Neo4jHTTP(args.url, args.database, args.user, os.environ.get("NEO4J_PASSWORD"))
        exists, data = client.commit([
            {"statement": "MATCH (s:TakeSegment:HistoryNode {history_id:$scope_id}) RETURN count(s) AS segments", "parameters": params},
            {"statement": cypher, "parameters": params},
        ])
        if not exists["data"][0]["row"][0]:
            raise ValueError("Scope not imported in this database")
        result = {"scope_id": scope_id, "query": args.name,
                  "rows": [dict(zip(data["columns"], entry["row"], strict=True)) for entry in data["data"]]}
    print(json.dumps(result, ensure_ascii=True, indent=2, sort_keys=True))


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, RuntimeError, sqlite3.Error) as exc:
        sys.exit(f"history-graph: {exc}")
