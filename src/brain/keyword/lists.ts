// 밤 FSM이 고르는 세 목록(상태·트리거·로봇 행동). keyword 세션이 정하고 고친다(2026-11-30 사용자 결정).
// fsm 쪽(src/brain/userfsm/fsm.ts Lists)은 읽어서 쓰기만 한다.
// 세 목록은 서로 연결하지 않는다: 어느 트리거로 어느 상태에 가고 무슨 행동을 하는지는 밤에 LLM이 정한다(정답 누설 막기, 사용자 「왜 우릭 정답을 만들고있는거임?」).
// 2026-12-02 사용자 결정: 사진 AI가 사진 한 장의 장면그래프를 바로 답하고(VLM_FACTS_ONLY=1), 판단 글은 {person}{방}, {물건}{상태}{방}, {person}{관계}{대상} 줄이다
// (src/brain/keyword/text.ts). 상황(하는 일)은 판단 AI가 장면그래프 변화로 판단한다. 상태·하는 일 트리거는 이름만 둔다(사용자 「2」).
// 이름은 영어다(사용자 「앵간하면 영어로」): 판단 글 낱말(World State 영어 키)과 같은 말로 맞춘다. 상태 이름의 활동과 트리거 이름의 활동은 같은 낱말이다
// (예: 트리거 「drinking started」 ↔ 상태 「drinking ongoing」). 예전 「음수 중」↔「마시기 시작」처럼 이름이 달라 판단 AI가 상태를 못 고르던 일을 막는다.

/** 하는 일 10개: 트리거 「<활동> started」·「<활동> stopped」와 상태 「<활동> ongoing」·「<활동> done」의 앞부분. 사진 한 장 낱말로 알아챌 길이 없는 활동은 뺐다(12-02). */
export const ACTIVITIES = [
  "drinking", "eating", "cooking", "washing_dishes", "watching_tv", "using_phone", "using_laptop", "reading", "grooming", "resting",
] as const;

/** 상태 이름 끝: fsm 쪽이 「<활동><DOING>」「<활동><DONE>」 모양을 본다(fsm.ts DOING·DONE). */
export const DOING = " ongoing";
export const DONE = " done";

/** 카메라 트리거 32개와 판단 글로 알아내는 기준. {…}{…}{…}는 판단 글 줄 그대로(cup_N은 컵·병·캔: cup_N, bottle_N, beer_can_N).
 *  하는 일 시작·멈춤 20개는 기준 없이 이름만(빈 글): 판단 AI가 장면그래프 변화로 판단한다. fsm 쪽 LLM이 최근 판단 글을 보고 고른다.
 *  「put cup in sink」도 이름만이다: 장소가 방이 되어(12-02) 「싱크대 안」 줄이 없다. */
export const CAMERA_TRIGGERS: Readonly<Record<string, string>> = {
  // 사람 오가기·자리·자세. 어디서 떠났는지는 지금 상태로 안다(2026-12-01 사용자 「가」)
  "person appeared": "{person}{…} starts right after {person}{left_seat|seat_out_of_view|not_visible}{…}",
  "left seat": "{person}{left_seat}{…} starts",
  "sat down": "{person}{sitting_on}{…} starts",
  "lay down on sofa": "{person}{lying_on}{sofa} starts",
  "lay down on bed": "{person}{lying_on}{bed} starts",
  "fall suspected": "{person}{fallen_on}{floor} starts",
  // 하는 일 시작·멈춤: 이름만
  ...Object.fromEntries(ACTIVITIES.flatMap((a) => [[`${a} started`, ""], [`${a} stopped`, ""]])),
  // 컵·물건
  "picked up cup": "{person}{holding}{cup_N} starts",
  "put down cup": "{person}{holding}{cup_N} ends while {cup_N} stays in view",
  "poured into cup": "{person}{pouring_into}{cup_N} starts",
  "cup became empty": "{cup_N}{empty}{…} starts",
  "put cup in sink": "",
  "stood at fridge": "{person}{standing_at}{fridge} starts",
};

/** 말 트리거 5개: 들은 말 줄(「사람이 말함: 「…」」)을 보고 고른다. 말은 판단에만 쓰고 기록에는 가려진다. */
export const SPEECH_TRIGGERS: Readonly<Record<string, string>> = {
  "said it is hot": "words like 덥다 or 더워",
  "asked for water": "asks for water or says they are thirsty",
  "asked for beer": "asks for beer",
  "called the robot": "calls the robot (클로이드)",
  "other request": "any other request",
};

/** 가전 트리거 8개: 가전에서 자동으로 온다고 가정한다. keyword 쪽을 거치지 않고 fsm 큐에 바로 들어간다. 끝 낱말이 가전 상태다(fsm 쪽 run.ts DEVICE_WORDS). */
export const APPLIANCE_TRIGGERS = [
  "tv on", "tv off", "fridge opened", "fridge closed", "light on", "light off", "aircon on", "aircon off",
] as const;

/** 트리거 45개(카메라 32 + 말 5 + 가전 8). Timeout은 fsm 규칙이 따로 더하므로 넣지 않는다. 「없음」「자리 안 보임」은 트리거가 아니다. */
export const TRIGGERS = [...Object.keys(CAMERA_TRIGGERS), ...Object.keys(SPEECH_TRIGGERS), ...APPLIANCE_TRIGGERS];

/** 상태 20개: 「활동 + ongoing/done」. 설명 없이 이름만 준다(2026-12-02 사용자 「2」). 처음 상태 「대기」는 fsm 쪽이 따로 둔다. */
export const STATES = ACTIVITIES.flatMap((a) => [`${a}${DOING}`, `${a}${DONE}`]);

/** 로봇 행동 11개(영어 이름) → 실제 로봇 일 이름(src/act/tasks.ts, 한국어). tasks.ts에서 「알려 주기」 둘을 빼고 TV 켜기·끄기를 더한 것에서
 *  「컵에 물 채워 주기」를 뺐다(2026-12-01 사용자 「컵에 물채우기 행동 그냥 빼」). Start_Timer·Stop_Timer는 fsm 규칙이 따로 더한다. */
export const ACTION_TASKS = {
  "clear cup": "컵 치우기", "pour cola into cup": "컵에 콜라 따라 주기", "bring a glass of water": "물 한 잔 가져다주기", "bring beer": "맥주 가져다주기",
  "clear beer can": "맥주 캔 치우기", "turn on aircon": "에어컨 켜기", "turn on tv": "TV 켜기", "turn off tv": "TV 끄기",
  "move laundry to dryer": "세탁물 건조기로 옮기기", "ask the user": "사용자에게 물어보기", "answer the call": "부름에 응하기",
} as const;
export const ACTIONS = Object.keys(ACTION_TASKS) as (keyof typeof ACTION_TASKS)[];

/** fsm.ts Lists 모양({ states, signals, actions })으로 묶은 것. */
export const LISTS = { states: STATES, signals: TRIGGERS, actions: [...ACTIONS] };
