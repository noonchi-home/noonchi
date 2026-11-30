// 컵 사건 어댑터: 사진·집 상태마다 목표 사실의 식사 근거와 지금 계획으로 CupObservation을 돌리고 /act/cup_observation으로 낸다.
// 식탁 관찰 자리(meal_watch)가 없는 집은 보지 않는다.
import { CupObservation } from "../../goal/index.js";
import type { WorldView } from "../../contract/world.js";
import type { HomeCore } from "./core.js";
import { ManualCupFeed } from "./manual-cup.js";

const CUP_ACTION = "컵 치우기";

export class HomeCup {
  private readonly watch: CupObservation;
  private readonly manual: ManualCupFeed | null;
  private world: WorldView | null = null;
  private input: {ref:string; offset:number; capture:number} | null = null;
  constructor(private readonly core: HomeCore) {
    this.manual = core.manual ? new ManualCupFeed(core) : null;
    this.watch = new CupObservation(core.twin.home.id, (e) => {
      if (this.world) this.manual?.event(e, this.world);
      core.out.act?.push("/act/cup_observation", {
      ...e, originId: JSON.stringify([core.epoch.boot, core.epoch.home, e.originId]),
      });
    });
  }

  see(world: WorldView): void {
    if (!this.core.scene?.stations?.meal_watch) return;
    if (this.manual && this.core.phone) {
      const capture = Math.max(world.frame_ms ?? -1, world.household_photo?.at_ms ?? -1);
      if (capture < 0 || (this.input && capture < this.input.capture)) return;
      const evidence = this.core.phone.cameraInput("live:" + this.core.epoch.boot, capture).evidence;
      if (!evidence) return;
      const {ref,offsetMs} = evidence;
      if (!this.input || this.input.ref !== ref || offsetMs < this.input.offset) {
        this.watch.reset(capture);
        this.manual.reset(ref, capture);
      }
      this.input = {ref,offset:offsetMs,capture};
    }
    const plan = this.core.plans?.current();
    const assisting = plan?.status === "running" && plan.goal === CUP_ACTION;
    this.world = world;
    this.manual?.see(world);
    if (!this.manual || this.manual.picturedOnSource(world))
      this.watch.observe(world, this.core.goalFacts?.meal, assisting, this.core.nowMs());
    this.manual?.dispatch(world);
  }
}
