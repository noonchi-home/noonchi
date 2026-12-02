// 대시보드 화면 글: 칩 이름과 지금 상태 한 줄, YOLO 이름(감지 종류 → 화면 이름, 낱말 표 src/world/vocab.ts).
import { CLASSES, STATES } from "../../../src/world/vocab.ts";
import { ROBOT_STATE_LABELS } from "../../../src/act/labels.ts";

export const WORDS = {
  manual: {
    statesLabel: "현재 상태", activeNodes: "활성 노드", decisionBasis: "판단 근거", observation: "최근 관찰", checkNext: "확인할 점", waitingPerson: "활동 확인 중",
    noLearnedActivity: "아직 학습한 활동 없음", start: "세션 시작", person: "사용자 상태", robot: "로봇 상태",
    bus: "Node Bus",
    traceTitle: "Agent Trace",
    /** 장면 그래프 카드: 제목, 표 칸, 앞 답에 없던 관계 표시, 답 없음. idle은 사용자 FSM 처음 상태의 이름. */
    sceneGraph: "장면 그래프", sceneColumns: ["주어", "관계", "대상", "장소"], changed: "바뀜", noScene: "장면 답 없음",
    idle: "대기",
    /** 사용자 FSM(src/brain/userfsm) 화면 이름: 상태는 「활동 + 중·끝」(drinking ongoing → 음수 중), 근거 관계의 생김·없어짐.
     *  카메라 Trigger 이름은 Trigger 정의 표(src/brain/keyword/triggers.ts label)에, 그 밖의 Trigger(말·가전·타이머) 이름은 여기에 둔다. */
    userFsm: {
      /** 사용자 FSM 상태 이름(src/brain/keyword/lists.ts STATES) → 화면 이름. 처음 상태 idle은 「대기」(idle). */
      states: {
        "drinking ongoing": "음수 중", "drinking done": "음수 끝", "eating ongoing": "식사 중", "eating done": "식사 끝",
        "cooking ongoing": "요리 중", "cooking done": "요리 끝", "washing_dishes ongoing": "설거지 중", "washing_dishes done": "설거지 끝",
        "watching_tv ongoing": "TV 시청 중", "watching_tv done": "TV 시청 끝", "using_phone ongoing": "휴대폰 사용 중", "using_phone done": "휴대폰 사용 끝",
        "using_laptop ongoing": "노트북 사용 중", "using_laptop done": "노트북 사용 끝", "reading ongoing": "독서 중", "reading done": "독서 끝",
        "grooming ongoing": "몸단장 중", "grooming done": "몸단장 끝", "resting ongoing": "휴식 중", "resting done": "휴식 끝",
      } as Record<string, string>,
      triggers: { Timeout: "타이머 끝남", "said it is hot": "덥다고 말함", "asked for water": "물을 부탁함", "asked for beer": "맥주를 부탁함",
        "called the robot": "로봇을 부름", "other request": "다른 부탁", "tv on": "TV 켜짐", "tv off": "TV 꺼짐", "fridge opened": "냉장고 열림",
        "fridge closed": "냉장고 닫힘", "light on": "조명 켜짐", "light off": "조명 꺼짐", "aircon on": "에어컨 켜짐", "aircon off": "에어컨 꺼짐" } as Record<string, string>,
      change: { start: "시작", end: "끝" },
      timer: (sec: number) => `타이머 ${sec}초`,
      /** 현재 판단 카드: 행동 전 기다림, 타이머 동안 기다림, 행동마다 할 말·하는 중·마친 말(실행 모듈이 멈추면 그 까닭 글). */
      wait: "다음 변화를 기다릴게요.",
      waitTimer: (sec: number) => `${sec}초 기다릴게요.`,
      say: {
        "clear cup": { intent: "컵을 치울게요.", doing: "컵을 치우고 있어요.", done: "컵을 다 치웠어요." },
        "turn off tv": { intent: "TV를 끌게요.", doing: "TV를 끄고 있어요.", done: "TV를 껐어요." },
      } as Record<string, { intent: string; doing: string; done: string }>,
      tvOffSeen: "TV가 꺼진 걸 확인했어요.",
    },
    sameStamp: "기록상 0초",
    speaker: "눈치",
    noTrace: "기록된 Agent Trace 없음",
    decision: "현재 판단", task: "작업 진행", noTask: "진행 중인 작업 없음",
    details: "반성 기록", unavailable: "기록을 불러오지 못했어요.",
    previous: "이전", next: "다음", play: "재생", pause: "일시정지", live: "현재로", loading: "기록을 읽는 중",
    noDelivery: "수신 기록 없음", noReflection: "반성 기록 없음", evidence: "관찰 근거", policy: "정책", unchanged: "유지",
    generalization: "다른 장면에서의 효과 미검증", independentlyChecked: "독립 장면에서 검증",
    versions: (fsm: number, policy: number) => `FSM v${fsm} · 정책 v${policy}`,
    states: { drinking: "음수 중", drink_ended: "음수 끝", watching: "TV 시청 중", watch_ended: "TV 시청 끝" },
    actions: { observe_next: "다음 활동 관찰", inspect_cup: "컵 안 확인", ask_resident: "남은 음료 처리 의사 확인", carry_cup: "컵 정리 시작", turn_off: "TV 끄기", wait: "대기" },
    actors: {resident:"사용자",performer:"시연자",agent:"로봇",device:"기기",unknown:"조작자 미확인"},
    edgeActions: { observe: "관찰", wait: "대기", consider_tv_off: "TV 끄기 검토", consider_cup_cleanup: "컵 정리 검토", start_timer: "타이머 시작", stop_timer: "타이머 취소" },
    /** 관찰 신호의 사건 이름(장면 그래프 트리거 줄·상태도·반성 기록이 함께 쓴다, control 12-02). */
    signals: { watching: "시청 시작", viewer_left: "시청 자리 떠남", viewing_area_empty: "시청 자리 빔", viewer_present: "시청 자리에 사람 옴", tv_on: "TV 켜짐", tv_off: "TV 꺼짐",
      drinking: "마시기 시작", cup_left: "컵 두고 떠남", cup_on_table: "식탁에 컵 놓임", cup_reused: "같은 컵 다시 씀", cup_missing_on_return: "돌아와 컵 없음",
      cup_in_sink: "컵 싱크대에 놓임", cup_carried: "컵 들고 감", cup_carried_by_resident: "사용자가 컵 들고 감", cup_empty: "컵 비었음 확인", cup_contains_drink: "음료 남음 확인", cup_contents_unknown: "내용물 확인 못 함", drink_finished: "마시기 끝", timeout: "타이머 끝남" },
    beforeMove: "운반 시작 전", asOf: "기록 시각", timer: "타이머", replayVideo: "관찰 영상",
    cost: ["너무 이른 정리", "놓친 도움", "불필요한 이동", "불필요한 질문", "중복 명령"], before: "이전", candidate: "후보",
    twin: "기록된 집 상태", power: { on: "켜짐", off: "꺼짐", unknown: "미확인" },
    personGraph: "사용자 상태도", robotGraph: "로봇 상태도", noVideo: "이 시점의 영상 없음",
    noStates: "상태 전이 기록 없음", source: { video: "재생 영상", external: "외부 관찰 기록", device: "기기 보고", phone: "폰 관찰", simulated: "트윈 모의 신호", clock: "타이머" },
    evaluatedOffline: "저장된 관찰로 비교", actualResults: "실행 기록", observationLog: "검토한 관찰",
    unrecognizedCleanup: "인식하지 못한 직접 정리", taskGoal: "작업 목표", taskStep: "현재 단계", response: "폰 응답",
    execution: {decided: "준비", planned: "계획 준비", running: "진행", verifying: "결과 확인 중", done: "완료", failed: "실패"},
    contents: { empty: STATES.empty.label, drink: "음료 남음", unknown: "내용물 미확인" },
    stage: { requested: "명령 요청", received: "노드 수신", sent: "폰에 전송", confirmed: "상태 확인", observed: "영상에서 관찰", simulated: "트윈 모의 신호", done: "실행 응답", failed: "실행 실패", expired: "응답 기한 지남", unknown: "결과 미확인", cancelled: "취소" },
  },
  waiting: "기다리는 중",
  /** 메시지 상자 오른쪽 아래 이어짐 표시. */
  more: "▼",
  /** 시간 줄 카드: 줄 이름, 계획 밖 로봇, 지금 선, 초 눈금 「N초 전」, 반응 간격 「N.N초」. */
  timeline: {
    rows: { person: "사용자", robot: "클로이드" },
    checking: "사용자 상태 확인 중",
    watch: "지켜봄",
    robot: ROBOT_STATE_LABELS,
    now: "지금",
    ago: (sec: number) => `${sec}초 전`,
    gap: (sec: string) => `${sec}초`,
  },
  /** 트윈 위 사람 이름표 「사람 · …」: 하는 일·자세를 모를 때, 안 보일 때. */
  personSeen: "보임",
  personGone: "안 보임",
  newHabit: "새로 배운 습관이에요",
  oldHabit: "전에 배운 습관이에요",
  /** 관찰 학습 중 Vision 위 줄(명령이 없을 때). */
  learning: "관찰 학습 중",
  /** 「System State」 칸(이름은 다른 칸처럼 영어): 줄 이름, 목표가 없을 때, 목표 상태 글(Agent Trace 목표 준비 줄과 같은 말), 로봇 상태 글(기록 DB 로봇 줄과 같은 말). */
  system: {
    title: "System Monitor", rows: { person: "Person FSM", agent: "Agent", robot: "Robot FSM" }, watching: "일상 관찰 중",
    goal: { armed: "준비 시작", planning: "미리 계획 작성 중", ready: "미리 만든 계획 준비됨", checking: "다음 활동 관찰 중", fired: "자리 이탈 확인", used: "준비한 목표 사용", dropped: "목표 종료" },
    robot: ROBOT_STATE_LABELS,
  },
  /** 설정 창 관찰 학습 줄: 이름, 상태, 단추. */
  learningRow: "관찰 학습", learningOn: "켜짐", learningOff: "꺼짐", learningStart: "시작", learningEnd: "끝내기",
  connectApp: "NOONCHI 앱으로 스캔해 서버에 연결하세요",
  appQrUnavailable: "앱에 연결할 HTTPS 주소가 없어요.",
  startAr: "폰에서 AR을 시작하세요.",
} as const;

export const BOX_NAME: Record<string, string> = Object.fromEntries(Object.entries(CLASSES).map(([k, c]) => [k, c.label]));
