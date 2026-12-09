import { render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { PHONE_LANDSCAPE_WIDTH, VisionPhoneLine } from "../../src/components/phone-top-line";

// 비전 칸은 폰 카메라 그림(가로로 든 실제 폰 화면)을 칸 너비로 줄여 보인다. 그 위 폰 명령 줄도 같은 비율로 줄어야 실제 폰에서 보이는 크기·자리 그대로다.
describe("비전 안 폰 명령 줄", () => {
  const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetWidth")!;
  afterEach(() => { Object.defineProperty(HTMLElement.prototype, "offsetWidth", original); });

  it.each([450, 231.25])("비전 칸 너비 %spx: 가로로 든 실제 폰 화면 너비로 그린 위 줄을 칸 너비 ÷ 폰 너비만큼 줄인다", width => {
    Object.defineProperty(HTMLElement.prototype, "offsetWidth", {
      configurable: true,
      get(this: HTMLElement) { return this.hasAttribute("data-phone-line") ? width : 0; },
    });
    render(<div className="relative"><VisionPhoneLine text="싱크대로 이동해 주세요" /></div>);
    const phone = document.querySelector<HTMLElement>("[data-phone-line] > [data-phone-screen]")!;
    expect(PHONE_LANDSCAPE_WIDTH).toBe(844);
    expect(phone.style.width).toBe("844px");
    expect(phone.style.transform).toBe(`scale(${width / 844})`);
    expect(phone.style.transformOrigin).toMatch(/^0(px)? 0(px)?$/);
    expect(phone).toHaveTextContent("싱크대로 이동해 주세요");
  });

  it("미어캣은 바탕 상자 없이 아이콘만 보인다", () => {
    render(<div className="relative"><VisionPhoneLine text="컵을 들어 주세요" /></div>);
    expect(document.querySelector("[data-phone-line] [data-shape]")?.getAttribute("data-shape")).toBe("mark");
  });
});
