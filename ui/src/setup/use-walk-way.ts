// 폰 보정 화면의 걷기 길(CloidWay): /api/scene 장면으로 만든다(calibrate-walk.ts sceneWay, 녹화 재생과 같은 격자 길 · 앞자리 · 대기 자리).
// 장면을 못 받거나 격자를 만들 수 없으면 null이고, 그때 보정 화면은 폰 눈 자리를 그대로 쓴다.
import { useEffect, useState } from "react";
import type { CloidWay } from "../../../src/layout/browser.ts";
import { sceneWay } from "./calibrate-walk";

type Scene = Parameters<typeof sceneWay>[0];

export function useWalkWay(home: string | null): CloidWay | null {
  const [way, setWay] = useState<CloidWay | null>(null);
  useEffect(() => {
    if (!home) return;
    let live = true;
    fetch("/api/scene")
      .then(async (r) => (r.ok ? ((await r.json()) as { scene?: Scene }).scene ?? null : null))
      .then((scene) => {
        if (!live || !scene?.plan || !Array.isArray(scene.objects)) return;
        try { setWay(sceneWay(scene)); } catch (e) { console.warn("[calibrate] 걷기 길을 만들지 못했어요", e); }
      }, () => {});
    return () => { live = false; };
  }, [home]);
  return way;
}
