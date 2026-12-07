import { Bot, CalendarDays, Eye, FlaskConical, GitCompare, House, Plug, Server, type LucideIcon } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";
import type { DayView } from "../../../src/contract/reflection.ts";
import { Button } from "../components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../components/ui/dialog";
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemMedia, ItemTitle } from "../components/ui/item";
import { QRCode } from "../components/ui/qr-code";
import { Status, StatusIndicator, StatusLabel } from "../components/ui/status";
import type { HubState } from "../lib/hub";
import { dayText } from "./clock";
import type { LeaveCompare } from "../../../src/contract/leave.ts";
import { LeaveCompareDialog } from "./LeaveCompareDialog";
import { RW } from "./reflection-words";
import { WORDS } from "./words";

/** 운영 모드 칩: 시험 모드 default, 실제 제어 warning. */
const MODE: Record<HubState["mode"], { text: string; variant: "default" | "warning" }> = {
  test: { text: "시험 모드", variant: "default" },
  live: { text: "실제 제어", variant: "warning" },
};

/** 설정 창 한 줄(Item sm): 아이콘, 이름, 오른쪽에 지금 상태. */
function Row({ icon: I, label, children }: { icon: LucideIcon; label: string; children: ReactNode }) {
  return (
    <Item size="sm" role="listitem" className="flex-nowrap">
      <ItemMedia><I className="size-4" aria-hidden="true" /></ItemMedia>
      <ItemContent>
        <ItemDescription>{label}</ItemDescription>
      </ItemContent>
      <ItemActions className="min-w-0">{children}</ItemActions>
    </Item>
  );
}

/** 날짜 줄: 왼쪽은 지금 시스템 날짜와 상태, 오른쪽은 「하루 마치기」. 하루 마치기를 켠 서버(day.finish)에서만 보인다.
 *  확인 창은 설정 창과 같은 Dialog 부품이다(대시보드에서 닿는 부품은 받은 글 크기만 쓴다: Alert Dialog는 커지는 글 토큰이라 npm run lint가 막는다). 
 *  반성 중(하루 마치기 중이거나 반성 화면이 도는 동안)에는 누른 날과 「밤 반성 중」이고 단추가 꺼진다. */
function FinishDayRow({ day, reflecting, failed, onFinish }: { day: DayView; reflecting: DayView | null; failed: boolean; onFinish: (day: string) => void }) {
  const [ask, setAsk] = useState(false);
  const busy = day.closing || reflecting !== null;
  const shown = reflecting ?? day;
  const state = busy ? RW.closing : failed ? RW.finishFailed : day.shift > 0 ? RW.skipped(day.shift) : null;
  return (
    <Row icon={CalendarDays} label={RW.dayLine(dayText(shown.today), state)}>
      <Button size="sm" disabled={busy} onClick={() => setAsk(true)}>{RW.finish}</Button>
      <Dialog open={ask} onOpenChange={setAsk}>
        <DialogContent className="sm:max-w-[420px]">
          <DialogHeader>
            <DialogTitle>{RW.ask}</DialogTitle>
            <DialogDescription>{RW.askLine}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose asChild><Button variant="outline">{RW.cancel}</Button></DialogClose>
            <Button onClick={() => { setAsk(false); onFinish(day.today); }}>{RW.finish}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Row>
  );
}

/** 판단 비교에 고를 날: 컵 떠남이 있는 시스템 날과 기본 날(첫 선택이 컵 정리 시작인 가장 늦은 날). */
export interface CompareDays { days: string[]; first: string | null }

/** 판단 비교 줄: 날 고르기(날마다 Button, 고른 날은 default · 나머지는 secondary)와 「보기」. 자료가 오면 판단 비교 창(같은 Dialog 부품)을 연다.
 *  Select Native·Radio Group은 커지는 글 토큰이라 대시보드에서 쓰면 npm run lint가 막는다. */
function CompareRow({ compare, onCompare }: { compare: CompareDays; onCompare: (from: string) => Promise<LeaveCompare | null> }) {
  const [day, setDay] = useState(compare.first ?? compare.days.at(-1)!);
  const [shown, setShown] = useState<LeaveCompare | null>(null);
  return (
    <Row icon={GitCompare} label={RW.compare.title}>
      <div role="radiogroup" aria-label={RW.compare.title} className="flex flex-wrap justify-end gap-1">
        {compare.days.map((d) => (
          <Button key={d} size="sm" role="radio" aria-checked={d === day} variant={d === day ? "default" : "secondary"} onClick={() => setDay(d)}>{RW.date(d)}</Button>
        ))}
      </div>
      <Button size="sm" variant="outline" onClick={() => { void onCompare(day).then(setShown, () => {}); }}>{RW.compare.show}</Button>
      <Dialog open={shown !== null} onOpenChange={(o) => { if (!o) setShown(null); }}>
        {shown && <LeaveCompareDialog data={shown} />}
      </Dialog>
    </Row>
  );
}

/**
 * 연결·운영 상태와 폰 홈 QR을 보여 준다.
 * 현재 트윈의 재생·시점 제어와 관찰 학습·판단 비교·하루 마치기를 함께 제공한다.
 */
export function SettingsDialog({ hub, twinControls, day = null, reflecting, failed = false, onFinish, learning = false, onLearning, compare = null, onCompare }: {
  hub: HubState;
  twinControls?: ReactNode;
  /** 시스템 날짜 상태(day 메시지). 하루 마치기를 켠 서버면 날짜 줄이 보인다. */
  day?: DayView | null;
  /** 반성 화면이 도는 동안 누른 날의 날짜 상태(넘긴 뒤에도 재생이 끝날 때까지). 돌지 않으면 null. */
  reflecting: DayView | null;
  /** 마지막 하루 마치기 요청이 실패했다. */
  failed?: boolean;
  onFinish?: (day: string) => void;
  /** 관찰 학습 중인가(서버 learning 메시지). */
  learning?: boolean;
  /** 관찰 학습 켜기·끄기(POST /api/learning). 없으면 그 줄이 없다. */
  onLearning?: (on: boolean) => void;
  /** 판단 비교에 고를 날. 날이 없으면 그 줄이 없다. */
  compare?: CompareDays | null;
  /** 고른 날부터 오늘까지 판단 비교(GET /api/leave-compare). 못 받으면 null. 없으면 그 줄이 없다. */
  onCompare?: (from: string) => Promise<LeaveCompare | null>;
}) {
  const mode = MODE[hub.mode];
  const previousFocus = useRef<HTMLElement | null>(null);
  return (
    <DialogContent aria-describedby={undefined} className="sm:max-w-[560px]"
      onOpenAutoFocus={() => { previousFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null; }}
      onCloseAutoFocus={event => {
        const element = previousFocus.current;
        if (element?.isConnected && element !== document.body) {
          event.preventDefault();
          element.focus();
        }
      }}>
      <DialogHeader>
        <DialogTitle>설정</DialogTitle>
      </DialogHeader>
      {twinControls && <Item variant="monitor" role="group" aria-label="트윈 제어 항목" className="grid min-w-0 items-stretch gap-3 p-3">
        <ItemTitle>트윈 제어</ItemTitle>
        {twinControls}
      </Item>}
      <ItemGroup role="list" aria-label="허브 상태">
        <Row icon={Plug} label="연결">
          <Status role="status" variant={hub.connected ? "success" : "error"}>
            <StatusIndicator live={hub.connected} />
            <StatusLabel>{hub.connected ? "실시간 연결됨" : "연결 끊김"}</StatusLabel>
          </Status>
        </Row>
        <Row icon={FlaskConical} label="운영 모드">
          <Status variant={mode.variant}>{mode.text}</Status>
        </Row>
        {onLearning && (
          <Row icon={Eye} label={WORDS.learningRow}>
            <Status variant={learning ? "warning" : "default"}>{learning ? WORDS.learningOn : WORDS.learningOff}</Status>
            <Button size="sm" variant="outline" onClick={() => onLearning(!learning)}>{learning ? WORDS.learningEnd : WORDS.learningStart}</Button>
          </Row>
        )}
        <Row icon={Server} label="허브"><ItemTitle>{hub.hub}</ItemTitle></Row>
        <Row icon={Bot} label="에이전트"><ItemTitle>{hub.agent}</ItemTitle></Row>
        <Row icon={House} label="집"><ItemTitle>{hub.home}</ItemTitle></Row>
        {day?.finish && onFinish && <FinishDayRow day={day} reflecting={reflecting} failed={failed} onFinish={onFinish} />}
        {compare && compare.days.length > 0 && onCompare && <CompareRow key={compare.days.join()} compare={compare} onCompare={onCompare} />}
      </ItemGroup>
      {hub.phoneUrl ? (
        <Item variant="muted" className="flex-nowrap">
          <ItemMedia>
            <QRCode value={hub.phoneUrl} size={132} variant="squares" aria-label="폰 연결 QR" />
          </ItemMedia>
          <ItemContent className="min-w-0">
            <ItemTitle>{WORDS.connectApp}</ItemTitle>
            <ItemDescription className="break-all">{hub.phoneUrl}</ItemDescription>
          </ItemContent>
        </Item>
      ) : <ItemDescription>{WORDS.appQrUnavailable}</ItemDescription>}
    </DialogContent>
  );
}
