"""Take-scoped identities and the Neo4j 5 transactional HTTP writer."""

import base64
import hashlib
import json
import re
from collections import Counter, defaultdict
from urllib.error import HTTPError, URLError
from urllib.parse import quote, urlsplit
from urllib.request import Request, urlopen


def canonical(value):
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False, allow_nan=False)


def digest(value):
    return hashlib.sha256(canonical(value).encode("utf-8")).hexdigest()


def identifier(value):
    if not re.fullmatch(r"[A-Za-z][A-Za-z0-9_]*", value):
        raise ValueError(f"Invalid Cypher identifier: {value!r}")
    return value


def property_value(value):
    if isinstance(value, list) and (not value or
            type(value[0]) in (str, int, bool, float) and all(type(v) is type(value[0]) for v in value)):
        return value
    if isinstance(value, (dict, list, tuple)):
        return canonical(value)
    return value


class Graph:
    def __init__(self, scope):
        if set(scope) != {"home", "session", "take", "segment"} or not all(
            isinstance(value, str) and value for value in scope.values()
        ):
            raise ValueError("The home, session, take and segment are all required")
        self.scope = dict(scope)
        self.nodes = {}
        self.edges = {}
        self.root = self.node("TakeSegment", "segment", **scope)

    def key(self, label, local_id):
        return digest(["noonchi-history-v1", self.scope, identifier(label), local_id])

    def node(self, label, local_id, /, **properties):
        key = self.key(label, local_id)
        node = self.nodes.setdefault(key, {"id": key, "label": label, "local_id": local_id, "props": {}})
        for name, value in properties.items():
            if value is None:
                continue
            if name in node["props"] and node["props"][name] != value:
                raise ValueError(f"Conflicting {label}.{name} for local identifier {local_id!r}")
            node["props"][name] = value
        return key

    def edge(self, source, kind, target, /, **properties):
        props = {k: v for k, v in properties.items() if v is not None}
        key = digest([source, identifier(kind), target, props])
        self.edges[key] = {"id": key, "source": source, "type": kind, "target": target, "props": props}
        return key

    def validate(self):
        for edge in self.edges.values():
            if edge["source"] not in self.nodes or edge["target"] not in self.nodes:
                raise ValueError(f"Unresolved endpoint for {edge['type']} ({edge['id']})")
        reserved = {"history_id", "history_digest", "history_local_id", "scope_id"}
        for record in (*self.nodes.values(), *self.edges.values()):
            if reserved.intersection(record["props"]):
                raise ValueError("Source properties overlap with reserved history keys")

    def fingerprint(self):
        return digest([self.nodes, self.edges])

    def summary(self):
        self.validate()
        return {
            "scope": self.scope, "scope_id": self.root, "fingerprint": self.fingerprint(),
            "node_count": len(self.nodes), "edge_count": len(self.edges),
            "node_labels": dict(sorted(Counter(n["label"] for n in self.nodes.values()).items())),
            "edge_types": dict(sorted(Counter(e["type"] for e in self.edges.values()).items())),
        }


class Neo4jHTTP:
    def __init__(self, url, database, user, password):
        parts = urlsplit(url)
        if parts.scheme not in ("http", "https") or not parts.hostname or parts.username is not None or parts.query or parts.fragment:
            raise ValueError("Use an HTTP(S) base URL without embedded credentials, query, or fragment")
        if not database or "/" in database:
            raise ValueError("Expected a Neo4j database name")
        self.endpoint = f"{url.rstrip('/')}/db/{quote(database, safe='')}/tx/commit"
        self.headers = {"Content-Type": "application/json", "Accept": "application/json"}
        if password is not None:
            token = base64.b64encode(f"{user}:{password}".encode("utf-8")).decode("ascii")
            self.headers["Authorization"] = "Basic " + token

    def commit(self, statements):
        body = canonical({"statements": statements}).encode("utf-8")
        req = Request(self.endpoint, data=body, headers=self.headers, method="POST")
        try:
            with urlopen(req, timeout=120) as response:
                result = json.loads(response.read())
        except HTTPError as exc:
            raise RuntimeError(f"Neo4j HTTP {exc.code}: {exc.reason}") from exc
        except URLError as exc:
            raise RuntimeError(f"Neo4j connection failed: {exc.reason}") from exc
        if result.get("errors"):
            raise RuntimeError("; ".join(f"{e['code']}: {e['message']}" for e in result["errors"]))
        return result["results"]


def write_graph(client, graph):
    graph.validate()
    fingerprint = graph.fingerprint()
    identity = {"scope_id": graph.root, "digest": fingerprint}
    statements = [{
        "statement": "MERGE (s:HistoryNode {history_id:$scope_id}) "
                     "ON CREATE SET s.history_digest=$digest RETURN s.history_digest AS digest",
        "parameters": identity,
    }]
    # A different snapshot cannot append to the same namespace. All data writes
    # share the transaction that acquired the unique scope identity above.
    guard = "MATCH (s:HistoryNode {history_id:$scope_id}) WHERE s.history_digest=$digest UNWIND $rows AS row "
    node_groups = defaultdict(list)
    for n in graph.nodes.values():
        props = {k: property_value(v) for k, v in n["props"].items()}
        props.update(scope_id=graph.root, history_local_id=property_value(n["local_id"]))
        node_groups[n["label"]].append({"id": n["id"], "props": props})
    for label, rows in sorted(node_groups.items()):
        statements.append({
            "statement": guard + "MERGE (n:HistoryNode {history_id:row.id}) "
                         + f"SET n:{identifier(label)}, n += row.props",
            "parameters": {**identity, "rows": rows},
        })
    edge_groups = defaultdict(list)
    for e in graph.edges.values():
        row = {k: e[k] for k in ("id", "source", "target")}
        row["props"] = {k: property_value(v) for k, v in e["props"].items()}
        edge_groups[e["type"]].append(row)
    for kind, rows in sorted(edge_groups.items()):
        statements.append({
            "statement": guard + "MATCH (a:HistoryNode {history_id:row.source}), (b:HistoryNode {history_id:row.target}) "
                         + f"MERGE (a)-[r:{identifier(kind)} {{history_id:row.id}}]->(b) SET r += row.props",
            "parameters": {**identity, "rows": rows},
        })
    constraints = [{"statement": "CREATE CONSTRAINT noonchi_history_id IF NOT EXISTS "
                                 "FOR (n:HistoryNode) REQUIRE n.history_id IS UNIQUE"}]
    catalogs = [
        {"ref": n["id"], "catalog_id": digest(n["props"]), "revision": n["props"]["revision"]}
        for n in graph.nodes.values()
        if n["label"] == "ReferenceCatalog" and n["props"].get("provenance") == "checkout_reference"
    ]
    if catalogs:
        constraints.append({"statement": "CREATE CONSTRAINT noonchi_shared_catalog_id IF NOT EXISTS "
                                         "FOR (n:OntologyCatalog) REQUIRE n.catalog_id IS UNIQUE"})
        statements.append({
            "statement": guard + "MATCH (n:ReferenceCatalog {history_id:row.ref}) "
                         "MERGE (c:OntologyCatalog {catalog_id:row.catalog_id}) "
                         "ON CREATE SET c.revision=row.revision "
                         "MERGE (n)-[:USES_SHARED_CATALOG]->(c)",
            "parameters": {**identity, "rows": catalogs},
        })
    client.commit(constraints)
    result = client.commit(statements)
    if result[0]["data"][0]["row"][0] != fingerprint:
        raise ValueError("Different fingerprint already imported for this exact scope; source snapshot or importer changed")
