// 밤 자기반성 화면(1280×848 한 장): 어제 FSM · 오늘 FSM 그림(Card · Status · Line Draw SVG)과 그날 기록(Card · Item).
// 칸 자리·상태 자리·화살표 꼴은 사용자가 고른 시안과 같다.
// 바뀐 전이는 빨강(delivery 선, brand 글), 빠진 전이는 어제 그림에서 빨간 점선, 타이머를 가진 상태는 빨간 테두리. 그 밖의 선 · 원은 회색(roomEdge, 시안 --line).
import { Card, CardDescription, CardTitle } from "../components/ui/card";
import { ItemDescription, ItemTitle } from "../components/ui/item";
import { LineDrawSvg } from "../components/ui/line-draw-svg";
import { Status } from "../components/ui/status";
import { NIGHT_WORDS, type EdgeKind, type NightView, type ViewEdge, type ViewFsm } from "./night-view";

/** 화면 크기와 칸 자리(시안 그대로, CSS px). */
export const STAGE = { width: 1280, height: 848 } as const;
export const BOXES = { before: [24, 100, 608, 500], after: [648, 100, 608, 500], events: [24, 616, 1232, 208] } as const;
/** 그림 칸(카드 안 왼쪽 24 · 위 56)과 상태 원 자리: TV 시청 짝은 위, 음수 짝은 아래. */
export const GRAPH = { left: 24, top: 56, width: 560, height: 420 } as const;
const R = 40;
export const SPOTS: Readonly<Record<string, [number, number]>> = {
  "TV 시청 중": [120, 70], "TV 시청 끝": [440, 70], "음수 중": [150, 275], "음수 끝": [430, 275],
};

type P = [number, number];
interface Shape { d: string; end: P; toward: P; at: P; anchor: "middle" | "start" }

/** 화살표 꼴(시안 edgeShape와 같은 수): 끝 자리·끝 방향(화살촉), 글 자리. */
export function shapeOf(kind: EdgeKind, [ax, ay]: P, [bx, by]: P): Shape {
  const mx = (ax + bx) / 2;
  switch (kind) {
    case "straight": return { d: `M ${ax + R} ${ay} L ${bx - R - 4} ${by}`, end: [bx - R - 4, by], toward: [ax + R, ay], at: [mx, ay - 10], anchor: "middle" };
    case "top": return { d: `M ${ax + 26} ${ay - 30} Q ${mx} ${ay - 120} ${bx - 28} ${by - 32}`, end: [bx - 28, by - 32], toward: [mx, ay - 120], at: [mx + 30, ay - 84], anchor: "middle" };
    case "back": return { d: `M ${ax - 26} ${ay + 30} Q ${mx} ${ay + 120} ${bx + 28} ${by + 32}`, end: [bx + 28, by + 32], toward: [mx, ay + 120], at: [mx, ay + 96], anchor: "middle" };
    case "loopTop": return { d: `M ${ax - 16} ${ay - R + 2} C ${ax - 50} ${ay - 120} ${ax + 50} ${ay - 120} ${ax + 16} ${ay - R - 2}`, end: [ax + 16, ay - R - 2], toward: [ax + 50, ay - 120], at: [ax - 60, ay - 112], anchor: "start" };
    // 음수 중 왼쪽 위 → 왼쪽으로 돌아 TV 시청 중 왼쪽 아래(고리 · 고리 글 왼쪽 빈 자리). 글은 화살촉 바로 오른쪽 아래, TV 시청 중 원과 Start_Timer 글 사이 띠.
    case "rise": return { d: `M ${ax - 28} ${ay - 28} C ${ax - 90} ${ay - 55} ${bx - 70} ${by + 90} ${bx - 28} ${by + 28}`, end: [bx - 28, by + 28], toward: [bx - 70, by + 90], at: [bx - 34, by + 63], anchor: "start" };
    case "loopLeft": return { d: `M ${ax - R + 4} ${ay + 18} C ${ax - 120} ${ay + 60} ${ax - 120} ${ay - 40} ${ax - R - 2} ${ay - 8}`, end: [ax - R - 2, ay - 8], toward: [ax - 120, ay - 40], at: [ax - 140, ay + 70], anchor: "start" };
    case "loopRight": return { d: `M ${ax + 36} ${ay - 17} C ${ax + 100} ${ay - 41} ${ax + 100} ${ay + 37} ${ax + 38} ${ay + 12}`, end: [ax + 38, ay + 12], toward: [ax + 100, ay + 37], at: [ax + 65, ay - 50], anchor: "middle" };
    case "loopLowerLeft": return { d: `M ${ax - 39} ${ay + 10} C ${ax - 90} ${ay + 14} ${ax - 62} ${ay + 85} ${ax - 28} ${ay + 29}`, end: [ax - 28, ay + 29], toward: [ax - 62, ay + 85], at: [ax - 128, ay + 49], anchor: "middle" };
    case "loopBottom": return { d: `M ${ax - 15} ${ay + 37} C ${ax - 36} ${ay + 103} ${ax + 48} ${ay + 97} ${ax + 20} ${ay + 35}`, end: [ax + 20, ay + 35], toward: [ax + 48, ay + 97], at: [ax + 9, ay + 98], anchor: "middle" };
  }
}

/** 화살촉(길이 9, 벌어진 각 0.45rad)을 끝에 붙인 path. */
function withHead(s: Shape): string {
  const dx = s.end[0] - s.toward[0], dy = s.end[1] - s.toward[1], l = Math.hypot(dx, dy) || 1;
  const [ux, uy] = [dx / l, dy / l];
  const side = (t: number): P => [s.end[0] - 9 * (ux * Math.cos(t) - uy * Math.sin(t)), s.end[1] - 9 * (ux * Math.sin(t) + uy * Math.cos(t))];
  const f = (p: P) => `${p[0].toFixed(1)} ${p[1].toFixed(1)}`;
  return `${s.d} M ${f(side(0.45))} L ${f(s.end)} L ${f(side(-0.45))}`;
}
const circle = ([x, y]: P) => `M ${x - R} ${y} a ${R} ${R} 0 1 0 ${2 * R} 0 a ${R} ${R} 0 1 0 ${-2 * R} 0`;

function Graph({ fsm }: { fsm: ViewFsm }) {
  const svg = { width: GRAPH.width, height: GRAPH.height, className: "absolute inset-0" };
  const lines = fsm.edges.flatMap((e, i) => {
    const a = SPOTS[e.from], b = SPOTS[e.to];
    return a && b ? [{ e, i, s: shapeOf(e.kind, a, b) }] : [];
  });
  const states = fsm.states.filter((id) => SPOTS[id]);
  return (
    <div role="img" aria-label={states.join(", ")} className="absolute" style={{ left: GRAPH.left, top: GRAPH.top, width: GRAPH.width, height: GRAPH.height }}>
      {lines.map(({ e, i, s }) => <Line key={i} i={i} e={e} s={s} />)}
      {states.map((id) => {
        const timer = fsm.timers?.[id];
        return <div key={id} data-state={id} data-timer={timer} className="pointer-events-none absolute inset-0">
          <LineDrawSvg {...svg} path={circle(SPOTS[id]!)} tone={timer ? "delivery" : "roomEdge"} strokeWidth={timer ? 2.5 : 1.5} />
        </div>;
      })}
      {states.map((id) => {
        const timer = fsm.timers?.[id];
        return <div key={`n:${id}`} data-state-label={id} className="absolute flex -translate-x-1/2 -translate-y-1/2 flex-col items-center gap-1" style={{ left: SPOTS[id]![0], top: SPOTS[id]![1] }}>
          <Status>{id}</Status>
          {timer && <Status variant="brand">{timer}</Status>}
        </div>;
      })}
      {lines.map(({ e, i, s }) => (
        <div key={`c:${i}`} data-chips={i} className={`absolute -translate-y-1/2 ${s.anchor === "middle" ? "-translate-x-1/2" : ""}`} style={{ left: s.at[0], top: s.at[1] - 5 + (e.label.length - 1) * 8 }}>
          {/* 여러 줄 글도 상자 하나(상자가 나뉘면 따로 읽힌다) */}
          <Status variant={e.mark ? "brand" : "default"} className={e.label.length > 1 ? `flex-col gap-0 ${s.anchor === "middle" ? "items-center" : "items-start"}` : undefined}>
            {e.label.map((t) => <span key={t} data-line>{t}</span>)}
          </Status>
        </div>
      ))}
    </div>
  );
}

function Line({ i, e, s }: { i: number; e: ViewEdge; s: Shape }) {
  return <div data-edge={i} data-kind={e.kind} data-mark={e.mark} className="pointer-events-none absolute inset-0">
    <LineDrawSvg width={GRAPH.width} height={GRAPH.height} className="absolute inset-0" path={withHead(s)} tone={e.mark ? "delivery" : "roomEdge"}
      strokeWidth={e.mark ? 2.5 : 1.5} dashed={e.mark === "gone"} />
  </div>;
}

function FsmCard({ side, fsm }: { side: "before" | "after"; fsm: ViewFsm & { head: string } }) {
  const [left, top, width, height] = BOXES[side];
  return <Card data-box={side} data-fsm-version={fsm.version} className="absolute" style={{ left, top, width, height }}>
    <CardTitle size="md" className="absolute left-5 top-4">{fsm.head}</CardTitle>
    {fsm.states.length ? <Graph fsm={fsm} /> : <div className="absolute inset-0 flex items-center justify-center"><CardDescription size="lg">{NIGHT_WORDS.empty}</CardDescription></div>}
  </Card>;
}

export function NightReflection({ view }: { view: NightView }) {
  const [left, top, width, height] = BOXES.events;
  return (
    <main data-night={view.sub} className="relative overflow-hidden" style={{ width: STAGE.width, height: STAGE.height }}>
      <CardTitle size="lg" className="absolute left-6 top-5">{view.title}</CardTitle>
      <CardDescription size="lg" className="absolute left-6 top-[60px]">{view.sub}</CardDescription>
      <FsmCard side="before" fsm={view.before} />
      <FsmCard side="after" fsm={view.after} />
      <Card data-box="events" className="absolute" style={{ left, top, width, height }}>
        <CardTitle size="md" className="absolute left-5 top-4">{view.day}</CardTitle>
        <div className="absolute inset-x-5 bottom-3 top-[52px] flex gap-8">
          {view.events.map((g) => (
            <section key={g.take} data-take={g.take} className="flex min-w-0 flex-col gap-1.5">
              <CardDescription>{g.take}</CardDescription>
              {g.rows.map(([t, what]) => <div key={t + what} data-row className="flex items-baseline gap-2 whitespace-nowrap">
                <ItemTitle className="w-11">{t}</ItemTitle><ItemDescription>{what}</ItemDescription>
              </div>)}
            </section>
          ))}
        </div>
      </Card>
    </main>
  );
}
