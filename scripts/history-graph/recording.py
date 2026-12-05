"""Read a private, copied video-execution archive without modifying its SQLite files."""
import hashlib
import json
import re
import shutil
import sqlite3
import tempfile
from collections import defaultdict
from contextlib import closing, contextmanager
from dataclasses import dataclass
from pathlib import Path, PureWindowsPath


@dataclass(frozen=True)
class Event:
    id: int
    at_ms: int
    kind: str
    subject: str | None
    data: dict
    basis: str = ""


@dataclass(frozen=True)
class TakeContext:
    take_dir: Path
    runtime: Path
    ledger: Path
    home: str
    session: str
    take: str
    segment: str
    sha: str
    start_ms: int
    end_ms: int
    start_basis: str
    end_basis: str
    events: tuple[Event, ...]


@contextmanager
def read_db(path):
    """Open a sealed archive. Even SQLite's shared-memory index stays outside the source."""
    path = Path(path).resolve()
    wal = Path(str(path) + "-wal")
    if not wal.exists() or wal.stat().st_size == 0:
        with closing(sqlite3.connect(path.as_uri() + "?mode=ro&immutable=1", uri=True)) as conn:
            yield conn
        return
    with tempfile.TemporaryDirectory(prefix="history-graph-") as temporary:
        copy = Path(temporary) / path.name
        shutil.copyfile(path, copy)
        shutil.copyfile(wal, str(copy) + "-wal")
        with closing(sqlite3.connect(copy.resolve().as_uri() + "?mode=ro", uri=True)) as conn:
            yield conn


def _json(path):
    return json.loads(path.read_text(encoding="utf-8-sig"))


def _recording(data):
    rec = data.get("recording")
    if not isinstance(rec, dict) or not isinstance(rec.get("ref"), str):
        return None
    sha = rec["ref"].removeprefix("sha256:")
    offset = rec.get("offsetMs")
    if not re.fullmatch("[0-9a-f]{64}", sha) or type(offset) is not int or offset < 0:
        return None
    return sha, offset


def _scope_matches(event, home, session):
    d = event.data
    if d.get("home_id", home) != home or d.get("session", session) != session:
        return False
    return d.get("event") not in ("node_delivery", "agent_trace") or event.subject == session


def _passes(rows):
    # sessionTimeline advances only on a forward capture; delayed model answers
    # carrying an older offset of the same video do not start another pass.
    passes = []
    last = None
    latest_capture = None
    for event in rows:
        d = event.data
        if d.get("event") != "node_delivery":
            continue
        if d.get("topic") not in ("/perception/scene", "/perception/frame") and not (
                d.get("topic") == "/world/state" and d.get("spatial") and d.get("recording")):
            continue
        if "recording" not in d and "frame_id" in d and d["frame_id"] is None:
            continue
        media = _recording(d)
        capture = d.get("observed_ms", event.at_ms)
        if latest_capture is not None and capture < latest_capture:
            if not media or not last or media[0] != last[0]:
                last = None
            continue
        latest_capture = capture
        if media and (last is None or media[0] != last[0] or media[1] < last[1]):
            passes.append((f"delivery-{event.id}", media[0], capture - media[1], event.id))
        last = media
    return passes


def select_take(take_dir: Path, segment: str | None = None) -> TakeContext:
    """Select a single camera pass in the session ledger identified by job.json.

    Event.basis distinguishes a recorded media reference, capture time and an
    association by journal time. end_ms is inclusive. The first/last bounds
    use the take's evidence wall-clock window when available.
    """
    take_dir = Path(take_dir).resolve()
    job = _json(take_dir / "job.json")
    home, session, sha = (job.get(k) for k in ("home", "session", "sha"))
    if not all(isinstance(v, str) and v for v in (home, session, sha)) or not re.fullmatch("[0-9a-f]{64}", sha):
        raise ValueError("job.json requires home, session and the 64-character video sha")
    if (home in {".", ".."} or home.endswith((".", " ")) or
            re.search(r'[<>:"/\\|?*\x00-\x1f]', home) or PureWindowsPath(home).is_reserved()):
        raise ValueError("job.json home must be one archive-local directory name")
    runtime = take_dir / "runtime" / "video-execution"
    if not (runtime / "homes" / home).resolve().is_relative_to(runtime.resolve()):
        raise ValueError("job.json home resolves outside the runtime archive")
    ledger = runtime / "manual-sessions" / hashlib.sha256(session.encode()).hexdigest() / "noonchi.db"
    evidence_file = take_dir / "evidence.json"
    evidence = _json(evidence_file) if evidence_file.is_file() else {}
    if evidence.get("session", session) != session or evidence.get("sha", sha) != sha:
        raise ValueError("evidence and job identify different archives")
    with read_db(ledger) as conn:
        rows = [Event(i, at, kind, subject, json.loads(raw) if raw else {})
                for i, at, kind, subject, raw in conn.execute(
                    "SELECT id, at_ms, kind, subject, data FROM events ORDER BY id")]
    foreign_scopes = any(not _scope_matches(row, home, session) for row in rows)
    rows = [row for row in rows if _scope_matches(row, home, session)]
    passes = _passes(rows)
    choices = [i for i,p in enumerate(passes) if p[1] == sha and (segment is None or p[0] == segment)]
    if len(choices) != 1:
        raise ValueError("select exactly one segment for this video: " + ", ".join(p[0] for p in passes if p[1] == sha))
    idx = choices[0]
    name, _, start, anchor_id = passes[idx]
    next_pass = passes[idx+1] if idx+1 < len(passes) else None
    start_basis = "delivery.observed_ms - recording.offsetMs"
    if idx == 0 and "startWall" in evidence:
        start = evidence["startWall"]
        start_basis = "evidence.json:startWall"
    if next_pass:
        end, end_basis = next_pass[2]-1, "next delivery pass origin minus 1 ms"
    else:
        end, end_basis = max(row.at_ms for row in rows), "last scoped ledger timestamp"
    if "endWall" in evidence and (not next_pass or evidence["endWall"] <= end):
        end, end_basis = evidence["endWall"], "evidence.json:endWall"
    if end < start:
        raise ValueError("invalid archive time window")

    selected = []
    for row in rows:
        d = row.data
        media = _recording(d)
        if media and media[0] != sha:
            continue
        if foreign_scopes and not ("session" in d or ("home_id" in d and row.subject == session)):
            continue
        capture = d.get("observed_ms", d.get("captured_at_ms"))
        clock = capture if type(capture) is int else row.at_ms
        if not start <= clock <= end:
            continue
        if capture is None and ((idx and row.id < anchor_id) or (next_pass and row.id >= next_pass[3])):
            continue
        basis = "recorded_media_and_capture" if media else ("capture_time_in_segment" if capture is not None else "journal_time_in_segment")
        selected.append(Event(row.id, row.at_ms, row.kind, row.subject, d, basis))
    return TakeContext(take_dir, runtime, ledger, home, session, take_dir.name, name, sha, start, end,
                       start_basis, end_basis, tuple(selected))


def _props(data, *names):
    return {k:data[k] for k in names if k in data and data[k] is not None}


def _recording_frame(g, source, row):
    rec = _recording(row.data)
    observed = row.data.get("observed_ms")
    if rec is None or observed is None:
        return None
    sha, offset = rec
    frame = g.node("RecordingFrame", f"{sha}:{offset}:{observed}", media_sha=sha, offset_ms=offset, observed_ms=observed)
    g.edge(source, "AT_RECORDED_FRAME", frame, basis="recorded_ref_offset_and_capture")
    return frame


def _add_observation(g, row, delivery, frame, vlm, object_ids, frame_relations):
    d = row.data
    props = _props(d, "observed_ms", "frame_id", "scene_kind")
    obs = g.node("Observation", str(row.id), event_id=row.id, source="noonchi.db/events", **props)
    g.edge(obs, "RECORDED_IN", delivery, basis="delivery_payload")
    g.edge(g.root, "HAS_OBSERVATION", obs)
    if frame:
        g.edge(obs, "AT_RECORDED_FRAME", frame, basis="recorded_ref_offset_and_capture")
        frame_relations.setdefault(frame, [])
    originals = vlm.get((d.get("frame_id"), d.get("observed_ms")), [])
    if len(originals) == 1:
        original = originals[0]
        result = g.node("VlmResult", str(original.id), event_id=original.id, frame_id=original.subject,
                        observed_ms=original.data["captured_at_ms"], source="noonchi.db/events")
        g.edge(obs, "MATCHES_VLM_RESULT", result, basis="unique_equal_frame_id_and_capture")
    for i, fact in enumerate(d.get("relations", [])):
        rel = g.node("ObservedRelation", f"{row.id}:{i}", event_id=row.id, ordinal=i,
                     subject=fact["subject"], predicate=fact["relation"], object=fact["object"], **_props(fact, "place"))
        g.edge(obs, "HAS_RELATION", rel, basis="recorded_relation_array")
        for role in ("subject", "object"):
            name = fact[role]
            if name == "none":
                continue
            term = g.node("EntityTerm", name, name=name)
            g.edge(rel, role.upper()+"_TERM", term, basis="recorded_scene_term")
            if name in object_ids:
                instance = g.node("SceneObject", name, object_id=name)
                g.edge(rel, role.upper()+"_INSTANCE", instance, basis="exact_spatial_object_id_in_segment")
        if frame:
            frame_relations[frame].append((fact, rel))


def _add_world_objects(g, d, row_id, delivery):
    for i, item in enumerate(d.get("spatial", {}).get("objects", [])):
        object_id = item.get("id")
        if not object_id:
            continue
        obj = g.node("SceneObject", object_id, object_id=object_id, **_props(item, "cls"))
        seen = g.node("ObjectObservation", f"{row_id}:{i}", event_id=row_id, ordinal=i,
                      **_props(item, "status", "surface", "surface_label"), **_props(d, "observed_ms"))
        g.edge(delivery, "REPORTS_OBJECT", seen, basis="spatial.objects")
        g.edge(seen, "OBSERVES_OBJECT", obj, basis="recorded_object_id")


def _canonical(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def _user_records(ctx, relevant):
    records = defaultdict(list)
    path = ctx.runtime / "userfsm.db"
    if not path.exists():
        return records
    with read_db(path) as conn:
        for day, seq, key, raw in conn.execute(
                "SELECT day, seq, event_key, judgment FROM userfsm_records WHERE home=?", (ctx.home,)):
            canonical = _canonical(json.loads(raw))
            if canonical in relevant:
                records[canonical].append((day, seq, key))
    return records


def _delivery_signature(data, observed):
    # node-deliveries.ts retains this projection of the full history judgment.
    keys = ("trigger", "state", "activities", "happened", "evidence", "timer_end_ms")
    return (observed, _canonical(_props(data, *keys)))


def _match_evidence(evidence, frames, frame_relations):
    if evidence.get("change") == "end":
        return "reported_end", None
    if len(frames) != 1:
        return ("ambiguous_frame" if frames else "missing_frame"), None
    facts = frame_relations.get(next(iter(frames)))
    if facts is None:
        return "missing_observation", None
    if all(k in evidence for k in ("subject", "relation", "object")) and evidence.get("change") == "start":
        pattern = (evidence["subject"], evidence["relation"], evidence["object"])
        status = "unique_same_frame_relation"
    elif all(k in evidence for k in ("class", "attribute", "to")):
        # Archive relation rows carry the attribute value, not its attribute key.
        pattern = (evidence["class"], evidence["to"], "none")
        status = "unique_same_frame_value_candidate"
    else:
        return "unsupported_evidence_shape", None
    matches = [key for fact, key in facts if (fact["subject"], fact["relation"], fact["object"]) == pattern]
    if len(matches) != 1:
        return ("ambiguous_relation" if matches else "missing_relation"), None
    return status, matches[0]


def _add_judgment(g, row, deliveries, records, frame_relations):
    d = row.data
    raw = d["userfsm"] if d.get("event") == "node_delivery" else d
    matches = records.get(_canonical(raw), [])
    props = {"user_record_day": matches[0][0], "user_record_seq": matches[0][1],
             "user_record_event_key": matches[0][2], "record_match":"unique_equal_judgment"} if len(matches)==1 else {
             "record_match":"ambiguous" if matches else "missing"}
    judgment = g.node("UserJudgment", str(row.id), event_id=row.id, **props, **_props(d, "observed_ms"),
                      **_props(raw, "state", "trigger", "said", "said_states", "timer_end_ms", "rejected"),
                      activities_recorded=isinstance(raw.get("activities"), dict), source="noonchi.db/events")
    g.edge(g.root, "HAS_JUDGMENT", judgment)
    frame_candidates = set()
    for delivery, key, frame in deliveries:
        g.edge(judgment, "MATCHES_DELIVERY", key, basis="equal_judgment_projection_and_capture")
        if frame:
            frame_candidates.add(frame)
    if len(frame_candidates) == 1:
        g.edge(judgment, "AT_RECORDED_FRAME", next(iter(frame_candidates)), basis="matched_delivery_ref_offset_and_capture")
    g.node("UserJudgment", str(row.id), frame_match=("unique" if len(frame_candidates)==1 else
           "ambiguous" if frame_candidates else "missing"))
    trigger = g.node("Trigger", str(row.id), name=raw["trigger"], event_id=row.id,
                     present=raw["trigger"] != "none", evidence_recorded=bool(raw.get("evidence")))
    g.edge(judgment, "HAS_TRIGGER", trigger, basis="judgment.trigger")
    evidence = raw.get("evidence")
    if evidence:
        fields = _props(evidence, "subject", "relation", "object", "change", "class", "attribute", "from", "to")
        status, matched = _match_evidence(evidence, frame_candidates, frame_relations)
        fact = g.node("TriggerEvidence", str(row.id), event_id=row.id, scene_match=status, **fields)
        g.edge(trigger, "SUPPORTED_BY", fact, basis="judgment.evidence")
        if matched:
            edge = "MATCHES_RECORDED_RELATION" if status == "unique_same_frame_relation" else "SAME_FRAME_VALUE_CANDIDATE"
            g.edge(fact, edge, matched, basis=status)
    for i, happened in enumerate(raw.get("happened", [])):
        fields = _props(happened, "kind", "trigger", "action", "activity")
        fields.update({dest:happened[src] for src,dest in (("from","from_state"),("to","to_state"),("t","event_ms")) if src in happened})
        transition = g.node("UserTransition", f"{row.id}:{i}", event_id=row.id, ordinal=i, **_props(d,"observed_ms"), **fields)
        g.edge(judgment, "HAS_EVENT", transition, basis="judgment.happened")
        if happened.get("trigger") == raw["trigger"]:
            g.edge(transition, "TRIGGERED_BY", trigger, basis="same_judgment_trigger_name")
        elif happened.get("trigger"):
            event_trigger = g.node("Trigger", f"{row.id}:event:{i}", name=happened["trigger"], event_id=row.id,
                                   present=happened["trigger"] != "none", evidence_recorded=False)
            g.edge(transition, "TRIGGERED_BY", event_trigger, basis="judgment.happened.trigger")
    for activity,state in raw.get("activities", {}).items():
        active = g.node("ActivityState", f"{row.id}:{activity}", activity=activity, state=state, event_id=row.id)
        g.edge(judgment, "HAS_ACTIVE_STATE", active, basis="judgment.activities")


def load_recording(g, ctx):
    """Project selected ledger rows; a same-time or adjacent row alone is not a judgment join."""
    g.node("TakeSegment", "segment", media_sha=ctx.sha, start_ms=ctx.start_ms, end_ms=ctx.end_ms,
           start_basis=ctx.start_basis, end_basis=ctx.end_basis, bounds_inclusive=True, event_count=len(ctx.events),
           manifest_source="job.json", ledger_source=ctx.ledger.relative_to(ctx.take_dir).as_posix())
    signatures = defaultdict(list)
    judgments = []
    vlm = defaultdict(list)
    frame_relations = {}
    object_ids = set()
    for row in ctx.events:
        for item in row.data.get("spatial", {}).get("objects", []):
            if item.get("id") and item.get("id") != item.get("cls"):
                object_ids.add(item["id"])
        if row.kind == "vlm":
            vlm[(row.subject,row.data.get("captured_at_ms"))].append(row)
        elif row.kind == "userfsm":
            judgments.append(row)
    for row in ctx.events:
        d = row.data
        if d.get("event") != "node_delivery":
            continue
        fields = _props(d, "topic", "seq", "issued_ms", "received_ms", "observed_ms", "frame_id",
                        "device_id", "goal_id", "command_id", "task_id", "step_id", "robot_state", "power", "status")
        fields.update({dst:d[src] for src,dst in (("from","sender"),("to","recipient")) if src in d})
        delivery = g.node("NodeDelivery", str(row.id), event_id=row.id, source="noonchi.db/events", segment_basis=row.basis, **fields)
        g.edge(g.root, "HAS_DELIVERY", delivery, basis=row.basis)
        frame = _recording_frame(g, delivery, row)
        if d.get("topic") == "/perception/scene" and d.get("scene_kind") in ("scene","closer_scene"):
            _add_observation(g, row, delivery, frame, vlm, object_ids, frame_relations)
        if d.get("spatial"):
            _add_world_objects(g, d, row.id, delivery)
        if d.get("topic") == "/userfsm/happened" and d.get("userfsm"):
            signature = _delivery_signature(d["userfsm"], d.get("observed_ms"))
            signatures[signature].append((row, delivery, frame))
    full_by_signature = defaultdict(list)
    for row in judgments:
        full_by_signature[_delivery_signature(row.data,row.data.get("observed_ms"))].append(row)
    relevant = {_canonical(row.data) for row in judgments}
    stored = _user_records(ctx,relevant)
    for sig, full in full_by_signature.items():
        for row in full:
            _add_judgment(g, row, signatures.get(sig, []) if len(full)==1 else [], stored, frame_relations)
    for sig, copies in signatures.items():
        if sig in full_by_signature:
            continue
        # Without a full ledger row, matching payloads alone cannot collapse
        # separate judgments. issued_ms identifies the bus send in this scope.
        sends = defaultdict(list)
        for entry in copies:
            sends[entry[0].data.get("issued_ms",entry[0].id)].append(entry)
        for group in sends.values():
            _add_judgment(g, group[0][0], group, {}, frame_relations)
