// 자리 떠남 때 미리 만든 컵 치우기 계획(사용자 결정 12-02 「4번」, 기획서 #15·3.3·3.4). 사용자 FSM이 자리 떠남 화살표를 타면 서버 수동 컵 쪽이
// 그 컵의 컵 치우기 판단 기록으로 한 번 부르고(src/server/home/manual-cup.ts), 여기서 계획 모드를 한 번 불러 「준비됨」으로 둔다. 폰에는 보내지 않는다.
// 그 컵·회차의 판단이 오면 다시 짜지 않고 같은 계획 인자를 그 판단으로 다시 낸다(src/agent/planTools.ts resubmit):
// - 컵 안 확인: 앞부분(가기 → 위에서 보기, inspectOnly).
// - 컵 치우기: 그 확인을 한 로봇이 식탁에 그대로면(마지막 실행이 그 확인이고 대기 자리로 가는 길에 오르지 않음) 위에서 보기까지 뺀 남은 단계, 아니면 처음부터.
// 쓰는 조건은 대상 관계 하나다: 같은 컵이 준비 때 면 위에 있음(시연자 손의 컵은 이 계획을 실행하는 손, manualCupStillTarget과 같은 기준).
// 깨지면 그 준비를 버리고 지금처럼 새로 짠다. 다시 씀(런타임 표시가 풀림)·#20 취소면 버린다. 만드는 중에 온 판단은 그 호출을 기다려 쓴다.
import type { DecisionRecord } from "../../contract/events.js";
import type { AgentPlan, PlanResult } from "../../agent/index.js";
import { followedId } from "../tasks.js";
import { Part } from "../track/core.js";

interface Prepared {
  /** 준비 판단 기록 id(Agent Trace 목표 줄). */
  id: string;
  target: string;
  episode: string;
  /** 준비 때 컵이 놓인 면(대상 관계). */
  surface: string;
  abort: AbortController;
  done: Promise<PlanResult>;
  plan: AgentPlan | null;
  /** 이 계획의 앞부분을 실행한 컵 안 확인 판단 id. */
  inspect: string | null;
}

const CUT: PlanResult = { ok: false, error: "새 판단으로 바뀜" };

export class ManualPlan extends Part {
  private prepared: Prepared | null = null;
  private readonly jobs = new Set<Promise<unknown>>();

  /** 자리 떠남 화살표를 탄 때: 그 컵의 컵 치우기 계획을 한 번 만든다(앞 준비는 버린다). */
  prepare(d: DecisionRecord, surface: string): void {
    const m = d.manualCup;
    if (!m || this.core.stopped) return;
    this.drop();
    const abort = new AbortController();
    let out: PlanResult | Promise<PlanResult>;
    try {
      out = this.o.planner(d, abort.signal);
    } catch (e) {
      out = { ok: false, error: (e as Error).message };
    }
    const done = Promise.resolve(out).catch((e: unknown): PlanResult => ({ ok: false, error: (e as Error).message }));
    const p: Prepared = { id: d.id, target: m.target, episode: m.episode, surface, abort, done, plan: null, inspect: null };
    this.prepared = p;
    this.mark(p, "goal_planning");
    const job = done.then((r) => {
      if (this.prepared !== p) return;
      if (r.ok) {
        p.plan = r.plan;
        this.mark(p, "goal_ready");
        return;
      }
      this.prepared = null;
      this.o.events.log?.(`[경고] 미리 만들던 컵 치우기 계획 실패: ${r.error}`);
      this.mark(p, "failed");
    }).finally(() => { this.jobs.delete(job); });
    this.jobs.add(job);
  }

  /** 준비한 계획을 버린다(다시 씀·#20 취소·관계가 깨짐). 만드는 중이면 그 호출을 끊는다. */
  drop(): void {
    const p = this.prepared;
    if (!p) return;
    this.prepared = null;
    p.abort.abort();
    this.mark(p, "goal_dropped");
  }

  /** 판단 받기(start.ts)가 계획 모드를 부르기 전에 묻는다. 그 컵·회차의 컵 안 확인·컵 치우기 판단이면 준비한 계획(만드는 중이면 그 호출)으로 낸 결과.
   *  남은 음료 묻기·다른 컵·다른 회차·준비 없음이면 null(부르는 쪽이 계획 모드를 부른다). */
  take(d: DecisionRecord, signal: AbortSignal, fallback: () => PlanResult | Promise<PlanResult>): { out: PlanResult | Promise<PlanResult>; prepared: string } | null {
    const m = d.manualCup, p = this.prepared, reuse = this.o.goals.reuse;
    if (!m || !p || !reuse || m.selection === "ask_resident" || m.target !== p.target || m.episode !== p.episode) return null;
    const use = (r: PlanResult): PlanResult | Promise<PlanResult> => {
      if (signal.aborted) return CUT;
      if (this.prepared !== p || !r.ok) return fallback();
      if (!this.related(p)) {
        this.drop();
        return fallback();
      }
      const again = reuse(this.atTable(p, d) ? { ...d, manualCup: { ...m, afterInspect: true } } : d, r.plan);
      if (!again.ok) return fallback();
      if (m.inspectOnly) p.inspect = d.id;
      this.mark(p, "goal_used", d.id);
      return again;
    };
    return { out: p.plan ? use({ ok: true, plan: p.plan }) : p.done.then(use), prepared: p.id };
  }

  async idle(): Promise<void> {
    await Promise.all([...this.jobs]);
  }

  /** 대상 관계: 같은 컵(옮김 표시를 따라감)이 준비 때 면 위에 있다. 시연자가 든 컵은 이 계획을 실행하는 손이라 그대로다. */
  private related(p: Prepared): boolean {
    const world = this.o.state.view();
    const id = followedId(world, p.target);
    const cup = world.objects.find((o) => o.id === id);
    if (!cup || cup.status === "gone") return false;
    if (cup.facts.place?.value === "in_hand") return cup.handling?.actor === "performer";
    return cup.surface === p.surface;
  }

  /** 컵 치우기 판단 때 그 확인을 한 로봇이 식탁에 그대로인가: 마지막 실행이 이 계획의 컵 안 확인이고, 그 뒤 대기 자리로 가는 길에 오르지 않았다. */
  private atTable(p: Prepared, d: DecisionRecord): boolean {
    return !d.manualCup?.inspectOnly && p.inspect !== null && this.core.run?.decision.id === p.inspect && !this.core.dock.leftAfter(p.inspect);
  }

  private mark(p: Prepared, output: "goal_planning" | "goal_ready" | "goal_used" | "goal_dropped" | "failed", decision?: string): void {
    this.o.trace?.event("goal", { goal_id: p.id, object_id: p.target, ...(decision ? { decision_id: decision } : {}) }, output);
  }
}
