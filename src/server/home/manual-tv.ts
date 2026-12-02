// 녹화 재생 TV 전원 도장: 녹화로 본 TV 전원(신호 상태 다시 읽기·녹화 카메라)을 재생 실행마다 남겨, TV 끄기 실행(tv-power-wire)이
// 녹화 재생에서도 실시간 허브 도장과 같은 꼴로 전원 판본을 확인하게 한다. 사용자 FSM에 넣는 가전 Trigger는 판단 노드가 /device/changes에서 바로 만든다
// (src/brain/userfsm/node.ts). 옛 학습 세션 TV 신호·끄기 제안은 없다(2026-12-03 사용자 FSM으로 바꿈).
import type { PowerStamp } from "../../contract/devices.js";
import type { ManualEvidence } from "../../contract/manual-learning.js";

export class ManualTv {
  private readonly priorPower = new Map<string, {
    power: "on" | "off"; medium: ManualEvidence["medium"]; ref: string; observed: number; generation: number; run?: string;
  }>();
  constructor(private readonly o: { videoRun?: (input?: ManualEvidence) => string | undefined }) {}

  /** 본 전원. 같은 출처·같은 전원이면 판본을 올리지 않는다. 더 옛 관찰은 버린다. */
  power(device: string, power: "on" | "off", evidence: ManualEvidence, observed: number) {
    const {medium, ref} = evidence;
    const before = this.priorPower.get(device);
    if (before && observed < before.observed) return;
    const run = this.o.videoRun?.(evidence);
    const sameSource = before?.medium === medium && before.ref === ref && before.run === run;
    const changed = before?.power !== power || !sameSource;
    this.priorPower.set(device, {power, medium, ref, observed, run, generation:(before?.generation ?? 0) + Number(changed)});
  }

  /** 지금 재생 실행에서 본 전원 도장(실시간이거나 다른 실행이면 없음). */
  recordedStamp(device: string): PowerStamp | undefined {
    const seen = this.priorPower.get(device);
    if (seen?.run && seen.run === this.o.videoRun?.())
      return {power:seen.power,generation:seen.generation,command_id:null};
    return undefined;
  }
}
