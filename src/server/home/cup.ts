// 컵 사건 어댑터: 사진·집 상태마다 목표 사실의 식사 근거와 지금 계획으로 CupObservation을 돌리고 /act/cup_observation으로 낸다.
// 식탁 관찰 자리(meal_watch)가 없는 집은 보지 않는다. 사용자 상태는 사용자 FSM 판단 노드(src/brain/userfsm/node.ts)가 본다(옛 학습 세션 컵 신호는 없다).
import { CupObservation } from "../../goal/index.js";
import type { WorldView } from "../../contract/world.js";
import type { HomeCore } from "./core.js";

const CUP_ACTION = "컵 치우기";

export class HomeCup {
  private readonly watch: CupObservation;
  constructor(private readonly core: HomeCore) {
    this.watch = new CupObservation(core.twin.home.id, (e) => {
      core.out.act?.push("/act/cup_observation", {
      ...e, originId: JSON.stringify([core.epoch.boot, core.epoch.home, e.originId]),
      });
    });
  }

  see(world: WorldView): void {
    if (!this.core.scene?.stations?.meal_watch) return;
    const plan = this.core.plans?.current();
    const assisting = plan?.status === "running" && plan.goal === CUP_ACTION;
    this.watch.observe(world, this.core.goalFacts?.meal, assisting, this.core.nowMs());
  }
}
