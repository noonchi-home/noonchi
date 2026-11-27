// Vision 관찰 키워드 칩(KeywordChips.tsx): 값이 있는 칸만 「장소 · 식탁」 꼴 Status 칩으로, 다 비면 줄이 없다. 대시보드 폰 칸 영상 위에 얹는다.
import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { KeywordChips } from "../../src/dashboard/KeywordChips";
import { PhonePane } from "../../src/dashboard/PhonePane";
import { createSeenStore } from "../../src/dashboard/masks";

const ALL = { place: "식탁", posture: "앉아 있음", object: "컵", action: "컵을 들어 마심" };
const chips = (root: ParentNode) => [...root.querySelectorAll("[data-keyword]")].map((n) => n.textContent);

describe("관찰 키워드 칩", () => {
  it("값이 있는 칸만 「장소 · 식탁」 꼴 Status 칩으로, 사람이 안 보이면 줄이 없다", () => {
    const { container, rerender } = render(<KeywordChips k={ALL} />);
    expect(chips(container)).toEqual(["장소 · 식탁", "자세 · 앉아 있음", "물체 · 컵", "행동 · 컵을 들어 마심"]);
    expect([...container.querySelectorAll("[data-keyword]")].every((n) => n.getAttribute("data-slot") === "status")).toBe(true);
    rerender(<KeywordChips k={{ ...ALL, posture: null, object: null }} />);
    expect(chips(container)).toEqual(["장소 · 식탁", "행동 · 컵을 들어 마심"]);
    rerender(<KeywordChips k={{ place: null, posture: null, object: null, action: null }} />);
    expect(container.querySelector("[data-keywords]")).toBeNull();
  });

  it("대시보드 폰 칸은 영상 칸 안에 키워드 줄을 얹고, 키워드가 없으면 줄이 없다", () => {
    const box = { left: 0, top: 0, width: 640, height: 360 };
    const slot = { kind: "image" as const, src: "/x.webp", width: 640, height: 360 };
    const { container, rerender } = render(<PhonePane slot={slot} seen={createSeenStore()} box={box} connected command={null} keywords={ALL} />);
    expect(container.querySelector("[data-video] [data-keywords]")).not.toBeNull();
    expect(chips(container)).toHaveLength(4);
    rerender(<PhonePane slot={slot} seen={createSeenStore()} box={box} connected command={null} keywords={null} />);
    expect(container.querySelector("[data-keywords]")).toBeNull();
  });
});
