from collections import defaultdict, deque
from dataclasses import dataclass

import keywords_rules as rules
from body import trunk
from common import OBJECTS
from judge_text import APP_ROOM, REL, TV, VESSELS, WINDOW, atom, hand_put, our_spans, place_spans, render, runs, to_app
from keywords import Debounce, Gone, Walk, body_for, gaze_unknown, line, person_keep, photo_atoms, place_seen
from motion import Carry
from objects import Memory, merge_dets

PHOTO_STEP = 0.2


@dataclass
class Motion:
    last: float
    start: float
    end: float
    extreme: float


class HeightWindow:
    def __init__(self):
        self.samples = defaultdict(deque)
        self.active = {}

    def step(self, t, readings):
        events = []
        height_time = round(t, 1)
        for name in self.samples.keys() | readings.keys():
            samples = self.samples[name]
            while samples and height_time - samples[0][0] >= rules.HEIGHT_WIN + PHOTO_STEP - 1e-6:
                samples.popleft()
            if name in readings:
                samples.append((height_time, readings[name]))
            back = next(((s, z) for s, z in reversed(samples) if s <= height_time - rules.HEIGHT_WIN + 1e-6), None)
            for sign, relation in ((1, "moving_up"), (-1, "moving_down")):
                move_atom = line(name, relation)
                move = self.active.get(move_atom)
                z = sign * readings[name] if name in readings else None
                moving = back is not None and z is not None and z - sign * back[1] > rules.HEIGHT_THR
                if move is not None and (height_time - move.last >= rules.HEIGHT_WIN + PHOTO_STEP - 1e-6
                                         or (moving and back[0] > move.last + 1e-6)):
                    events.append(event(move.end, "end", move_atom, t))
                    del self.active[move_atom]
                    move = None
                if not moving:
                    continue
                if move is None:
                    segment = [(s, sign * h) for s, h in samples if s >= back[0]]
                    end, extreme = max(segment, key=lambda point: (point[1], -point[0]))
                    start, _ = min((point for point in segment if point[0] <= end), key=lambda point: (point[1], -point[0]))
                    move = Motion(height_time, min(t, start), min(t, end), extreme)
                    self.active[move_atom] = move
                    events.append(event(move.start, "start", move_atom, t))
                else:
                    end, extreme = max(((s, sign * h) for s, h in samples if s >= move.last),
                                       key=lambda point: (point[1], -point[0]))
                    move.last = height_time
                    if extreme > move.extreme:
                        move.end, move.extreme = min(t, end), extreme
            if not samples and name not in readings:
                del self.samples[name]
        return events

    def finish(self, t):
        events = [event(move.end, "end", a, t) for a, move in sorted(self.active.items())]
        self.active.clear()
        self.samples.clear()
        return events


def event(t, kind, a, known):
    return {"t": t, "kind": kind, "atom": a, "known": known}


class PhotoPipeline:
    def __init__(self, world, depth, camera_view=False):
        self.mem = Memory(OBJECTS, world, depth, PHOTO_STEP)
        self.debounce = Debounce(
            rules.photos(rules.START_S, PHOTO_STEP), rules.photos(rules.END_S, PHOTO_STEP),
            rules.photos(rules.BODY_END_S, PHOTO_STEP), rules.photos(rules.RESTART_S, PHOTO_STEP),
        )
        self.body = body_for(self.mem)
        self.walk, self.gone = Walk(), Gone()
        self.carry = Carry(world.margin) if depth is not None else None
        self.height = HeightWindow()
        self.place, self.half = None, 0.0
        self.camera_view = camera_view

    def step(self, row):
        mem, deb, t = self.mem, self.debounce, row["t"]
        objects = mem.step(row)
        events = [event(at, "rename", line(old, "renamed_to", new), t) for at, old, new in mem.renames]
        mem.renames.clear()
        for obj in objects:
            obj.trail.clear()
        atoms = photo_atoms(row, objects) | self.body.step(t, row["kpts"])
        pts = trunk(row["kpts"]) if row["kpts"] is not None and mem.depth is not None else []
        position = mem.depth.patch(t, pts) if pts else None
        if self.carry is not None:
            atoms |= self.carry.step(objects, position)
        since = {line("person", "holding", obj.name): obj.held_since
                 for obj in objects if obj.held_by and obj.held_since is not None}
        keep, walking = set(), False
        people = [det["box"] for det in merge_dets(row) if det["cls"] == "person"]
        if people:
            if position is not None:
                self.place = position
            box = max(people, key=lambda b: (b[2] - b[0]) * (b[3] - b[1]))
            if box[0] > 1 and box[2] < row["w"] - 1:
                self.half = (box[2] - box[0]) / 2
            walking = self.walk.step(t, position) and self.body.last == "standing"
            self.gone.step(True, walking=walking)
        elif self.camera_view and self.place is not None and mem.depth is not None and (cam := mem.world.at(t)) is not None:
            seen = place_seen(cam, lambda u, v: mem.depth.at_pixel(t, u, v), self.place, half=self.half)
            keep, atoms = person_keep(deb.on, atoms, self.gone.step(False, seen=seen) == "left")
        if walking:
            atoms = {a for a in atoms if not a.startswith("{person}{looking_at}{")}
        else:
            keep |= gaze_unknown(row, objects, deb.on)
        events.extend(event(at, kind, a, t) for at, kind, a in deb.step(t, atoms, since, keep))
        events.extend(self.height.step(t, {obj.name: obj.height for obj in objects if obj.height is not None}))
        return events

    def settled_before(self, t):
        pending = [start for _, start in self.debounce.run.values()]
        pending.extend(start for _, start in self.debounce.miss.values())
        pending.extend(start for _, start, _ in self.mem.grab.values())
        pending.extend(obj.held_since for obj in self.mem.objs if obj.held_since is not None
                       and line("person", "holding", obj.name) in self.debounce.run)
        return min([t - rules.HEIGHT_WIN - PHOTO_STEP, *pending])


class JudgeTimeline:
    def __init__(self, furniture_room):
        self.events = []
        self.rooms = []
        self.tv = []
        self.furniture_room = furniture_room
        self.floor, self.settled = 0.0, 0.0
        self.place_starts = {}
        self.older_vessel_spans = set()

    def step(self, t, events, scene, settled_before=None):
        self.events.extend(events)
        if "room" in scene:
            room = APP_ROOM.get(scene["room"], scene["room"])
            self._change(self.rooms, scene.get("room_at_s", t), room)
        if "tv_on" in scene:
            on = scene["tv_on"]
            self._change(self.tv, scene.get("tv_at_s", t),
                         None if on is None else atom(TV, "turned_on" if on else "turned_off", "living_room"))
        self.settled = t if settled_before is None else settled_before

    def _change(self, samples, t, value):
        if samples and t < samples[-1][0]:
            return
        t = max(t, self.floor)
        if samples and t == samples[-1][0]:
            samples.pop()
        if not samples or samples[-1][1] != value:
            samples.append((t, value))

    def text(self, t, origin):
        known = [e for e in self.events if e["known"] <= t + 1e-9]
        known.sort(key=lambda e: (e["t"], e["kind"] != "end", e["atom"]))
        spans = our_spans({"events": known}, float("inf"))
        renames = [(e["t"], e["atom"]) for e in known if e["kind"] == "rename"]
        room_changes = dict(self.rooms)
        room_times = sorted({self.floor} | {s for s in room_changes if s >= self.floor}
                            | {e["t"] for e in known if e["kind"] != "rename" and e["t"] >= self.floor})
        room_samples = []
        room = next((name for s, name in reversed(self.rooms) if s <= self.floor), None)
        for at in room_times:
            room = room_changes.get(at, room)
            room_samples.append((at, room))
        places = [(a, self.place_starts.get(a, start) if start == self.floor else start, end)
                  for a, start, end in place_spans(spans, room_samples, self.furniture_room, float("inf"))]
        mapped = hand_put(spans + list(self.older_vessel_spans))[:len(spans)]
        visible = [(to_app(a), start, end) for a, start, end in mapped] + places + runs(self.tv, float("inf"))
        output = render(visible, t, float("inf"), renames=renames, origin=origin)
        before = min(t - WINDOW, self.settled)
        if before > self.floor:
            self._compact(before, spans, places)
        return output

    def _compact(self, before, spans, places):
        self.floor = before
        self.place_starts = {a: start for a, start, end in places if start <= before < end}
        for samples in (self.rooms, self.tv):
            previous = next((i for i in range(len(samples) - 1, -1, -1) if samples[i][0] <= before), 0)
            del samples[:previous]
        expired = [(a, start, end) for a, start, end in spans if end < before]
        old_starts = {(a, start) for a, start, _ in expired}
        old_ends = {(a, end) for a, _, end in expired}
        self.events = [e for e in self.events if
                       (e["atom"], e["t"]) not in (old_starts if e["kind"] == "start" else old_ends)
                       and (e["kind"] != "rename" or e["t"] >= before)]
        self.older_vessel_spans = vessel_predecessors(
            [*self.older_vessel_spans, *expired], [span for span in spans if span[2] >= before],
        )


def vessel_predecessors(expired, current):
    # hand_put only compares the latest holding/placed predecessor starting before a sink placement.
    by_name = defaultdict(list)
    for span in expired:
        match = REL.match(span[0])
        if match and match[2] in ("holding", "placed_on"):
            name = match[3] if match[2] == "holding" else match[1]
            if name and name.rsplit("_", 1)[0] in VESSELS:
                by_name[name].append(span)
    keep = {max(rows, key=lambda row: (row[2], row[0])) for rows in by_name.values()}
    for a, start, _ in current:
        match = REL.match(a)
        if match and match[2] == "placed_on" and match[3] in ("sink_counter", "sink"):
            candidates = [span for span in by_name[match[1]] if span[1] < start]
            if candidates:
                keep.add(max(candidates, key=lambda row: (row[2], row[0])))
    return keep
