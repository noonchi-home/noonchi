import { expect, it } from "vitest";
import { visionPanelSize, visionPanelStyle } from "../../src/dashboard/vision-panel";

it("shows the Vision panel at 40% of the twin, between 185 and 360 px wide", () => {
  expect(visionPanelSize({width:1159,height:784}).width).toBe(360);
  expect(visionPanelSize({width:700,height:500}).width).toBeCloseTo(280);
  expect(visionPanelSize({width:320,height:205}).width).toBe(185);
  expect(visionPanelSize({width:1159,height:784}).height).toBeCloseTo(360 * 9 / 16);
  expect(visionPanelStyle.width).toBe("clamp(185px, 40%, 360px)");
});
