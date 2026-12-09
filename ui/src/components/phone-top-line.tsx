import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Avatar, AvatarImage } from "./ui/avatar";
import { LiquidGlass } from "./ui/liquid-glass";
import { cn } from "../lib/utils";

/**
 * 실제 폰 위 줄(data-phone-zone=top): 왼쪽 위 미어캣(lead), 그 옆 지금 할 명령 한 줄(text, 없으면 null). 상태 표시줄 아래에서 시작한다(안전 영역, 없으면 28px + 8px).
 * 명령 말풍선은 글 너비만큼만 차지한다(남은 너비를 채우지 않음, 긴 명령은 화면 안에서 줄을 바꾼다).
 * 실제 폰 화면(ui/src/phone PhoneScreen, lead는 설정 단추)과 대시보드 비전 미니맵만 보기(ui/src/dashboard MinimapView)가 같은 부품·배치·글로 쓴다.
 * 자리(fixed 등)는 놓는 쪽이 className으로 주거나 이 줄을 자리 잡은 칸 안에 놓는다.
 */
export function PhoneTopLine({ lead, text, trailing, className }: { lead: ReactNode; text: string | null; trailing?: ReactNode; className?: string }) {
  return (
    <div data-phone-zone="top" className={cn("flex items-start gap-2 px-4 pt-[calc(max(env(safe-area-inset-top),28px)+8px)]", className)}>
      {lead}
      {text !== null && (
        <LiquidGlass mode="opaque" radius={16} role="status" aria-live="polite" className="min-w-0" contentClassName="px-3.5 py-3">
          <p data-phone-text="명령" className="break-keep">{text}</p>
        </LiquidGlass>
      )}
      {trailing}
    </div>
  );
}

/** 가로 폰 화면 너비(CSS px). 폰 화면 시험과 폰 녹화가 쓰는 844×390의 너비. */
export const PHONE_LANDSCAPE_WIDTH = 844;

/**
 * 비전 칸 위 폰 위 줄. 비전은 폰 카메라 그림을 가로 폰 화면 너비에서 칸 너비로 줄여 보이므로,
 * 위 줄도 폰 화면 너비로 그린 뒤 같은 비율(칸 너비 ÷ 폰 너비)로 줄인다: 폰에서 보이는 크기·자리 그대로 작게 보인다.
 */
export function VisionPhoneLine({ text }: { text: string | null }) {
  const line = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = line.current;
    if (!el) return;
    const read = () => setWidth(el.offsetWidth);
    read();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return <div ref={line} data-phone-line className="pointer-events-none absolute inset-x-0 top-0 z-50">
    <div data-phone-screen style={{ width: PHONE_LANDSCAPE_WIDTH, transformOrigin: "0 0", ...(width > 0 && { transform: `scale(${width / PHONE_LANDSCAPE_WIDTH})` }) }}>
      <PhoneTopLine lead={<MeerkatMark />} text={text} />
    </div>
  </div>;
}

/** 비전 위 줄 미어캣: 바탕 상자 없이 얼굴 아이콘만. */
function MeerkatMark() {
  return <Avatar shape="mark" className="size-10"><AvatarImage src="/brand/face-128.png" alt="" /></Avatar>;
}

/** 위 줄 미어캣 얼굴(실제 폰은 설정 단추 안). */
export function MeerkatFace() {
  return <Avatar shape="logo" className="size-10"><AvatarImage src="/brand/face-128.png" alt="" /></Avatar>;
}
