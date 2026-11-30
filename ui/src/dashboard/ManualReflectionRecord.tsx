import { useEffect, useRef, useState } from "react";
import type { ManualEdge, ManualObservation, ManualReflection, ManualSnapshot } from "../../../src/contract/manual-learning.ts";
import { api } from "../lib/api";
import { Button, type ButtonProps } from "../components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../components/ui/card";
import { FsmPane } from "./FsmPane";
import { lastWhere } from "./manual-timeline";
import { WORDS } from "./words";

const W = WORDS.manual;
const version = (v: ManualSnapshot["versions"]) => `V${v.fsm}`;
const keyOf = (e: ManualEdge) => JSON.stringify([e.from, e.to, e.signals, e.action, e.delayMs ?? null]);
function timeOf(ms: number) {
  const tenths = Math.round(ms / 100);
  return `${Math.floor(tenths/600)}:${(tenths%600/10).toFixed(1).padStart(4,"0")}`;
}

function comparisonSpots(states: readonly string[], size: {width: number; height: number}) {
  const columns = Math.min(2, states.length);
  const rows = Math.ceil(states.length / columns);
  const cellWidth = size.width / columns, cellHeight = size.height / rows;
  const r = Math.min(35, cellWidth / 4, cellHeight / 3);
  return states.map((id, i) => ({id, r, x: (i % columns + .5) * cellWidth, y: (Math.floor(i / columns) + .5) * cellHeight}));
}

function replayChanges(reflection: ManualReflection) {
  const fsm = reflection.before.fsm === reflection.after.fsm ? "before" : "candidate";
  const policy = reflection.before.policy === reflection.after.policy ? "before" : "candidate";
  const baseline = reflection.comparisons.find(c => c.fsm === "before" && c.policy === "before");
  const chosen = reflection.comparisons.find(c => c.fsm === fsm && c.policy === policy);
  if (!baseline || !chosen) return [];
  const changed: [string, number | undefined, number | undefined][] = [
    ["놓친 사용자 행동 결과", baseline.missedResidentOutcomes?.length, chosen.missedResidentOutcomes?.length],
    [W.unrecognizedCleanup, baseline.unrecognizedPersonalCleanup, chosen.unrecognizedPersonalCleanup],
    ...(["earlyCleanup","missedHelp","unnecessaryMoves","unnecessaryQuestions","duplicates"] as const).map(
      (k,i):[string,number,number] => [W.cost[i]!, baseline.scores[k], chosen.scores[k]]),
  ];
  return changed.flatMap(([name, a, b]) => a === undefined || b === undefined || a === b ? [] : [`${name} · 변경 전 ${a}건, 변경 후 ${b}건`]);
}

function VersionCard({ snapshot, before, previous, policyChanged }: { snapshot: ManualSnapshot; before: boolean; previous: ManualSnapshot; policyChanged: boolean }) {
  const inherited = new Set(previous.fsm.edges.map(keyOf));
  const edges = snapshot.fsm.edges.map(e => ({
    key: keyOf(e), from: e.from, to: e.to, line: "solid" as const,
    tone: !before && !inherited.has(keyOf(e)) ? "adopted" as const : "current" as const, chips: [],
  }));
  return <Card data-fsm-version={snapshot.versions.fsm}>
    <CardHeader><CardTitle size="md">{before ? "변경 전" : "변경 후"} · {version(snapshot.versions)}</CardTitle></CardHeader>
    <CardContent className="grid gap-3">
      {snapshot.fsm.states.length ? <div className="h-64"><FsmPane names={W.states} place={comparisonSpots}
        pane={{step: W.personGraph, states: snapshot.fsm.states, edges}} /></div> : <p>{W.noLearnedActivity}</p>}
      {policyChanged && <p>{W.policy} · {snapshot.policy.priority.map(a => W.actions[a]).join(" → ")}</p>}
      {!before && snapshot.fsm.edges.filter(e => !inherited.has(keyOf(e))).map(e => <p key={keyOf(e)}>
        {e.signals.map(s => W.signals[s]).join(" / ")} → {W.states[e.to]} · {W.edgeActions[e.action]}{e.delayMs === undefined ? "" : ` · ${e.delayMs/1000}초`}
      </p>)}
    </CardContent>
  </Card>;
}

function EvidenceMedia({ observation }: { observation: ManualObservation }) {
  const video = useRef<HTMLVideoElement>(null);
  const {ref, offsetMs, medium} = observation.evidence;
  const src = medium === "video" && /^sha256:[0-9a-f]{64}$/.test(ref) ? "/api/manual-learning/video/"+ref.replace(/^sha256:/, "")+".mp4" : null;
  useEffect(() => {
    const el = video.current;
    if (!el) return;
    function seek() { if (el) {el.pause(); el.currentTime = offsetMs/1000;} }
    if (el.readyState >= 1) seek();
    else el.addEventListener("loadedmetadata", seek);
    return () => el.removeEventListener("loadedmetadata", seek);
  }, [src, offsetMs]);
  return src ? <video ref={video} src={src} data-offset={offsetMs} aria-label={W.replayVideo}
    className="aspect-video w-full object-contain" controls playsInline preload="auto" /> : <p>{W.source[medium]}</p>;
}

async function load(seq: string | null) {
  if (seq !== null && !/^[1-9]\d*$/.test(seq)) throw Error(W.unavailable);
  const latest = await api<ManualSnapshot>("/api/manual-learning"+(seq === null ? "" : "?seq="+seq));
  if (!latest.ok || !latest.json || (seq !== null && latest.json.seq !== Number(seq))) throw Error(W.unavailable);
  const entry = seq !== null ? latest.json.entries.at(-1) : lastWhere(latest.json.entries, e => !!e.reflection);
  if (!entry?.reflection) throw Error(W.noReflection);
  const [before,after] = await Promise.all([entry.seq-1, entry.seq].map(n =>
    n === latest.json!.seq ? latest : api<ManualSnapshot>("/api/manual-learning?seq="+n)));
  const a = before.json, b = after.json;
  if (!before.ok || !after.ok || !a || !b || a.seq !== entry.seq-1 || b.seq !== entry.seq ||
    a.home !== b.home || a.session !== b.session || b.session !== latest.json.session ||
    a.versions.fsm !== entry.reflection.before.fsm || b.versions.fsm !== entry.reflection.after.fsm ||
    a.versions.policy !== entry.reflection.before.policy || b.versions.policy !== entry.reflection.after.policy) throw Error(W.unavailable);
  const cited = new Set(entry.reflection.evidence);
  const previous = lastWhere(a.entries, row => !!row.reflection)?.seq ?? 0;
  const observations = a.entries.flatMap(row => {
    const o = row.observation;
    if (!o || !cited.delete(JSON.stringify([o.evidence.ref,o.evidence.offsetMs,o.target,o.signal]))) return [];
    return [{ seq: row.seq, observation: o, current: row.seq > previous }];
  });
  if (cited.size) throw Error(W.unavailable);
  return {seq: entry.seq, reflection: entry.reflection, before: a, after: b,
    observations: [...observations.filter(o => o.current), ...observations.filter(o => !o.current)]};
}

function SelectionButton({selected, variant = "default", ...props}: ButtonProps & {selected: boolean}) {
  return selected ? <Button {...props} aria-pressed variant={variant} /> :
    <Button {...props} aria-pressed={false} variant="outline" />;
}

export function ManualReflectionRecord({seq}: {seq: string | null}) {
  const [record, setRecord] = useState<Awaited<ReturnType<typeof load>> | null>(null);
  const [error, setError] = useState("");
  const [selected, select] = useState(0);
  const [comparison, compare] = useState(false);
  useEffect(() => {
    let active = true;
    setError(""); setRecord(null); select(0); compare(false);
    void load(seq).then(r => {if (active) setRecord(r);}, e => {if (active) setError(e instanceof Error ? e.message : W.unavailable);});
    return () => { active = false; };
  }, [seq]);
  if (!record) return <main className="p-8"><p role={error ? "alert" : "status"}>{error || W.loading}</p></main>;
  const selectedRow = record.observations[selected];
  const policyChanged = record.before.versions.policy !== record.after.versions.policy;
  return <main data-reflection-seq={record.seq} className="mx-auto grid max-w-7xl content-start gap-5 p-6 lg:p-8">
    <header className="flex flex-wrap items-center justify-between gap-4">
      <div><CardTitle size="lg">저장된 자기반성 기록</CardTitle><CardDescription size="lg">Person FSM · {version(record.before.versions)} → {version(record.after.versions)}</CardDescription></div>
      <nav aria-label="자기반성 기록 보기" className="flex gap-2">
        <SelectionButton selected={!comparison} onClick={() => compare(false)}>{W.evidence}</SelectionButton>
        <SelectionButton selected={comparison} onClick={() => compare(true)}>FSM 변경</SelectionButton>
      </nav>
    </header>
    {comparison ? <>
      <Card><CardHeader><CardTitle size="md">변경 이유</CardTitle></CardHeader>
        <CardContent className="grid gap-2">{record.reflection.reason.map(s => <p key={s}>{s}</p>)}
          {replayChanges(record.reflection).map(s => <CardDescription key={s}>{W.evaluatedOffline} · {s}</CardDescription>)}</CardContent></Card>
      <div className="grid gap-4 md:grid-cols-2">
        <VersionCard before policyChanged={policyChanged} snapshot={record.before} previous={record.before} />
        <VersionCard before={false} policyChanged={policyChanged} snapshot={record.after} previous={record.before} />
      </div>
    </> : selectedRow ? <div className="grid items-start gap-4 lg:grid-cols-[2fr_1fr]">
      <Card><CardHeader><CardTitle size="md">{W.actors[selectedRow.observation.actor]} · {W.signals[selectedRow.observation.signal]}</CardTitle></CardHeader>
        <CardContent><EvidenceMedia observation={selectedRow.observation} /></CardContent></Card>
      <Card><CardHeader><CardTitle size="md">{W.evidence}</CardTitle></CardHeader>
        <CardContent className="grid max-h-[65vh] gap-2 overflow-y-auto">{record.observations.map(({seq: n, observation: o, current}, i) =>
          <div className="grid gap-2" key={n}>{(!i || current !== record.observations[i-1]?.current) &&
            <CardDescription>{current ? "이번 관찰" : "앞서 학습한 관찰"}</CardDescription>}
            <SelectionButton data-observation-seq={n} selected={i===selected} variant="secondary"
              className="justify-start" size="setup-sm" onClick={() => select(i)}>{timeOf(o.evidence.offsetMs)} · {W.signals[o.signal]}</SelectionButton></div>)}</CardContent></Card>
    </div> : <p>연결된 관찰 없음</p>}
  </main>;
}
