// 대시보드 화면 글: 칩 이름과 지금 상태 한 줄, YOLO 이름(감지 종류 → 화면 이름, 낱말 표 src/world/vocab.ts).
import { CLASSES } from "../../../src/world/vocab.ts";

export const WORDS = {
  waiting: "기다리는 중",
  /** 메시지 상자 오른쪽 아래 이어짐 표시. */
  more: "▼",
  /** 시간 줄 카드: 줄 이름, 계획 밖 로봇, 지금 선, 초 눈금 「N초 전」, 반응 간격 「N.N초」. */
  timeline: {
    rows: { person: "사용자", robot: "클로이드" },
    checking: "사용자 상태 확인 중",
    watch: "지켜봄",
    robot: { idle: "지켜봄", observe: "살펴보는 중", move: "이동 중", run: "실행 중", return: "충전 자리로 가는 중", return_room: "대기 자리로 가는 중", standby: "대기 중", recover: "다시 확인하는 중" },
    now: "지금",
    ago: (sec: number) => `${sec}초 전`,
    gap: (sec: string) => `${sec}초`,
  },
  /** 트윈 위 사람 이름표 「사람 · …」: 하는 일·자세를 모를 때, 안 보일 때. */
  personSeen: "보임",
  personGone: "안 보임",
  /** 마스코트 머리 위 모드 말풍선. */
  mode: { noonchi: "눈치 모드", coach: "코치 모드" },
  newHabit: "새로 배운 습관이에요",
  oldHabit: "전에 배운 습관이에요",
  offline: "연결 끊김 · 다시 연결 중",
  noRobot: "클로이드 위치 모름",
  /** 관찰 학습 중 Vision 위 줄(명령이 없을 때). */
  learning: "관찰 학습 중",
  /** 「System State」 칸(이름은 다른 칸처럼 영어): 줄 이름, 목표가 없을 때, 목표 상태 글(Agent Trace 목표 준비 줄과 같은 말), 로봇 상태 글(기록 DB 로봇 줄과 같은 말). */
  system: {
    title: "System State", rows: { person: "Person FSM", agent: "Agent", robot: "Robot FSM" }, watching: "일상 관찰 중",
    goal: { armed: "준비 시작", planning: "미리 계획 작성 중", ready: "미리 만든 계획 준비됨", checking: "다음 활동 관찰 중", fired: "자리 이탈 확인", used: "준비한 목표 사용", dropped: "목표 종료" },
    robot: { idle: "지켜봄", observe: "살펴보는 중", move: "이동 중", run: "실행 중", return: "충전 자리로 가는 중", return_room: "대기 자리로 가는 중", standby: "대기 중", recover: "다시 확인하는 중" },
  },
  /** 설정 창 관찰 학습 줄: 이름, 상태, 단추. */
  learningRow: "관찰 학습", learningOn: "켜짐", learningOff: "꺼짐", learningStart: "시작", learningEnd: "끝내기",
  /** Vision 관찰 키워드 칩 이름(KeywordChips.tsx). */
  keyword: { place: "장소", posture: "자세", object: "물체", action: "행동" },
  connectApp: "NOONCHI 앱으로 스캔해 서버에 연결하세요",
  appQrUnavailable: "앱에 연결할 HTTPS 주소가 없어요.",
  startAr: "폰에서 AR을 시작하세요.",
} as const;

export const BOX_NAME: Record<string, string> = Object.fromEntries(Object.entries(CLASSES).map(([k, c]) => [k, c.label]));
