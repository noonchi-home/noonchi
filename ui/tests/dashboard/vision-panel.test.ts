import { expect, it } from "vitest";
import { visionPanelSize, visionPanelStyle } from "../../src/dashboard/vision-panel";

// 2026-12-09 사용자가 고름: 그때 크기(트윈의 40%, 185~360px)의 1.25배. 1.5배는 식탁 장면을 가운데에 두면 1/3로 작아졌다.
it("shows the Vision panel at 50% of the twin, between 231.25 and 450 px wide", () => {
  expect(visionPanelSize({width:1159,height:784}).width).toBe(450);
  expect(visionPanelSize({width:700,height:500}).width).toBeCloseTo(350);
  expect(visionPanelSize({width:320,height:205}).width).toBe(231.25);
  expect(visionPanelSize({width:1159,height:784}).height).toBeCloseTo(450 * 9 / 16);
  expect(visionPanelStyle.width).toBe("clamp(231.25px, 50%, 450px)");
});
