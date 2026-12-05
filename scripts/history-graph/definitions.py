"""Recorded home definitions and checkout reference vocabularies for an archive segment."""

import json
import re
from collections import defaultdict
from pathlib import Path

from graph_store import digest
from recording import read_db


def _missing(g, field, reason):
    node = g.node("MissingDefinition", field, field=field, reason=reason)
    g.edge(g.root, "MISSING_DEFINITION", node)


def _reference(g):
    catalog = json.loads(Path(__file__).with_name("reference_catalog.json").read_text("utf-8"))
    ref = g.node("ReferenceCatalog", catalog["revision"], revision=catalog["revision"],
                 source_sha256=catalog["sources"], provenance="checkout_reference")
    g.edge(g.root, "HAS_REFERENCE_CATALOG", ref, basis="importer checkout; archive revision unverified")

    def definition(label, name, **properties):
        node = g.node(label, name, name=name, provenance="checkout_reference", **properties)
        g.edge(ref, "DEFINES", node)
        return node

    groups = {name: definition("OntologyGroup", name) for name in ("person", "object", "furniture")}
    for name, spec in catalog["classes"].items():
        cls = definition("EntityClass", name, **spec)
        g.edge(cls, "IN_GROUP", groups[spec["group"]])
    for name, spec in catalog["relations"].items():
        rel = definition("RelationDefinition", name, display_name=spec["label"], meaning=spec["hint"])
        g.edge(rel, "DOMAIN", groups[spec["from"]])
        g.edge(rel, "RANGE", groups[spec["to"]])
    for name, spec in catalog["attributes"].items():
        attr = definition("AttributeDefinition", name, display_name=spec["label"])
        for group in spec["for"]:
            g.edge(attr, "DOMAIN", groups[group])
    for name, spec in catalog["values"].items():
        value = definition("AttributeValue", name, display_name=spec["label"], meaning=spec.get("hint"))
        g.edge(value, "VALUE_OF", g.key("AttributeDefinition", spec["attribute"]))
    for name, spec in catalog["rooms"].items():
        definition("RoomDefinition", name, display_name=spec["label"])
    for spec in catalog["camera_triggers"]:
        name = spec["name"]
        props = {k: v for k, v in spec.items() if k not in ("label", "name")}
        trigger = definition("TriggerDefinition", name, display_name=spec["label"], **props)
        if spec["kind"] == "relation":
            g.edge(trigger, "TESTS_RELATION", g.key("RelationDefinition", spec["relation"]))
        else:
            g.edge(trigger, "TESTS_ATTRIBUTE", g.key("AttributeDefinition", spec["attribute"]))
    for kind in ("appliance", "speech"):
        for name in catalog[kind + "_triggers"]:
            definition("TriggerDefinition", name, kind=kind)
    robot = definition("RobotFSMDefinition", "robotState", source="src/machines/view.ts",
                       state_projection=catalog["robot_projection"])
    for name, display in catalog["robot_states"].items():
        g.edge(robot, "HAS_STATE", definition("RobotStateDefinition", name, display_name=display))
    _missing(g, "robot_fsm_recorded_version", "Archive samples carry state and step, without a robot definition revision.")


def _rows(db, table, query, parameters):
    if not db.is_file():
        return []
    with read_db(db) as conn:
        if not conn.execute("select 1 from sqlite_master where type='table' and name=?", (table,)).fetchone():
            return []
        return conn.execute(query, parameters).fetchall()


def _user_versions(g, ctx):
    versions = {}
    states = {}
    rules = defaultdict(list)
    rows = _rows(ctx.runtime / "userfsm.db", "userfsm_versions",
                 "select version,body from userfsm_versions where home=? order by version", (ctx.home,))
    for version, raw in rows:
        body = json.loads(raw)
        if body["version"] != version:
            raise ValueError("userfsm_versions primary key disagrees with body.version")
        vid = g.node("UserFSMVersion", version, version=version, day=body["day"], at_ms=body["atMs"],
                     kept=body.get("kept"), tries=body.get("tries"), errors=body.get("errors"),
                     definition_sha256=digest(body["fsm"]), source="userfsm.db:userfsm_versions")
        g.edge(g.root, "HAS_USER_FSM_VERSION", vid, basis="home-scoped row in captured database")
        versions[version] = body
        for state in body["fsm"]["states"]:
            name = state["id"]
            sid = g.node("UserStateDefinition", [version, name], name=name, version=version,
                         timer_sec=state.get("timerSec"))
            states[version, name] = sid
            g.edge(vid, "HAS_STATE", sid)
        for state in body["fsm"]["states"]:
            name = state["id"]
            for index, edge in enumerate(state["next"]):
                rid = g.node("UserTransitionRule", [version, name, index], version=version, rule_index=index,
                             from_state=name, to_state=edge["to"], on_any=edge["on"],
                             when_all=edge.get("when", []), action=edge.get("action"))
                g.edge(vid, "HAS_RULE", rid)
                g.edge(rid, "FROM_STATE", states[version, name])
                if (version, edge["to"]) in states:
                    g.edge(rid, "TO_STATE", states[version, edge["to"]])
                for signal in edge["on"]:
                    rules[version, name, edge["to"], signal].append(rid)
                    t = g.key("TriggerDefinition", signal)
                    if t in g.nodes:
                        g.edge(rid, "ON_TRIGGER", t, basis="exact checkout trigger name")
                for signal in edge.get("when", []):
                    t = g.key("TriggerDefinition", signal)
                    if t in g.nodes:
                        g.edge(rid, "REQUIRES_TRIGGER_STATE", t, basis="exact checkout trigger name")
    if not rows:
        _missing(g, "userfsm_versions", "No userfsm_versions row for this home in the captured database.")
    return versions, states, rules


def _manual_versions(g, ctx):
    scope = json.dumps([ctx.home, ctx.session], separators=(",", ":"), ensure_ascii=False)
    rows = _rows(ctx.runtime / "manual-learning.db", "manual_versions",
                 "select kind,version,body from manual_versions where scope=? order by kind,version", (scope,))
    for kind, version, raw in rows:
        body = json.loads(raw)
        node = g.node("ManualLearningVersion", [kind, version], kind=kind, version=version,
                      definition=body, source="manual-learning.db:manual_versions")
        g.edge(g.root, "HAS_MANUAL_LEARNING_VERSION", node, basis="recorded home/session scope")
    if not rows:
        _missing(g, "manual_versions", "No manual_versions row for this home/session.")


def _stations(g, ctx):
    path = ctx.runtime / "homes" / ctx.home / "stations.json"
    if not path.is_file():
        _missing(g, "stations", "The captured home does not contain stations.json.")
        return
    config = json.loads(path.read_text("utf-8-sig"))
    for station in config["stations"]:
        key = g.node("Station", station["id"], station_id=station["id"], display_name=station.get("name"),
                     room=station.get("room"), roles=station.get("roles"), version=config.get("version"),
                     position=station.get("position"), source="stations.json")
        g.edge(g.root, "HAS_STATION", key, basis="home configuration in archive")
        for surface_id in station.get("surfaces", []):
            surface = g.node("HomeObject", surface_id, object_id=surface_id, source="stations.json:surfaces")
            g.edge(key, "CONFIGURED_SURFACE", surface)


def _link_reference(g, event):
    label, p, key = event["label"], event["props"], event["id"]

    def match(kind, target_label, name, basis):
        if name is not None and (target := g.key(target_label, name)) in g.nodes:
            g.edge(key, kind, target, basis=basis)

    if label == "RobotStateSample":
        match("MATCHES_REFERENCE_STATE", "RobotStateDefinition", p.get("state"), "equal state name; checkout reference")
    elif label == "Trigger":
        match("MATCHES_TRIGGER_DEFINITION", "TriggerDefinition", p.get("name"), "equal trigger name; checkout reference")
    elif label == "ObservedRelation":
        predicate = p.get("predicate")
        if p.get("object") == "none":
            match("MATCHES_VALUE", "AttributeValue", predicate, "recorded value; checkout reference")
        else:
            match("MATCHES_PREDICATE", "RelationDefinition", predicate, "recorded relation; checkout reference")
        match("MATCHES_ROOM", "RoomDefinition", p.get("place"), "recorded place; checkout reference")
    elif label == "EntityTerm":
        token = p["name"]
        name = re.sub(r"_\d+$", "", token)
        target = g.key("EntityClass", name)
        if target in g.nodes:
            basis = "exact class token" if token == name else "class_number naming convention"
            g.edge(key, "MATCHES_CLASS_TERM", target, basis=basis)
            resolution = "checkout_class"
        else:
            resolution = "unresolved"
        g.node(label, event["local_id"], class_resolution=resolution)
    elif label == "SceneObject":
        object_id = p.get("object_id", "")
        match("MATCHES_HOME_OBJECT_ID", "HomeObject", object_id, "exact archived surface identifier")
        cls = p.get("cls")
        if cls:
            match("MATCHES_CLASS", "EntityClass", cls, "recorded class; checkout reference")
        else:
            cls = re.sub(r"_\d+$", "", object_id)
            match("MATCHES_CLASS", "EntityClass", cls, "class token or class_number naming convention")


def load_definitions(g, ctx):
    events = list(g.nodes.values())
    _reference(g)
    versions, states, rules = _user_versions(g, ctx)
    _manual_versions(g, ctx)
    _stations(g, ctx)
    parents = {e["target"]: g.nodes[e["source"]]["props"] for e in g.edges.values()
               if e["type"] in ("HAS_ACTIVE_STATE", "HAS_EVENT") and g.nodes[e["source"]]["label"] == "UserJudgment"}
    for event in events:
        _link_reference(g, event)
        label, p, key = event["label"], event["props"], event["id"]
        if label == "Decision" and p.get("version_namespace") == "userfsm":
            version = p.get("memory_version")
            resolution = "unrecorded" if version is None else "missing_in_archive"
            if version in versions:
                g.edge(key, "RECORDED_USER_FSM_VERSION", g.key("UserFSMVersion", version),
                       basis="userfsm decision.memory_version matched to archived home/version")
                resolution = "matched"
            g.node(label, event["local_id"], user_fsm_version_resolution=resolution)
        if label not in ("UserJudgment", "ActivityState", "UserTransition"):
            continue
        judgment = parents.get(key, p)
        at = judgment.get("observed_ms")
        day = judgment.get("user_record_day")
        if day is not None:
            candidates = [v for v, b in versions.items() if b["day"] == day - 1]
            basis = "preceding recorded training day; event has no explicit version"
        elif at is not None:
            preceding = [(b["atMs"], v) for v, b in versions.items() if b["atMs"] <= at]
            latest = max((t for t, _ in preceding), default=None)
            candidates = [v for t, v in preceding if t == latest]
            basis = "latest stored version timestamp before observation; event has no explicit version"
        else:
            continue
        for version in candidates:
            if label == "UserJudgment":
                g.edge(key, "CANDIDATE_USER_FSM_VERSION", g.key("UserFSMVersion", version), basis=basis)
            if (state := states.get((version, p.get("state")))):
                g.edge(key, "MATCHES_STATE_CANDIDATE", state, basis=basis)
            if label == "UserTransition":
                for rid in rules.get((version, p.get("from_state"), p.get("to_state"), p.get("trigger")), []):
                    g.edge(key, "MATCHES_RULE_CANDIDATE", rid, basis=basis,
                           matched="from_state, to_state, trigger", guard_satisfaction="unverified")
