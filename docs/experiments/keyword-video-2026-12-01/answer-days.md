# 날짜별 정답 (평가 전용, 사용자 확인 2026-12-01 「ㅇㅇ맞아」)

영상 하나를 하루로 본다. 낮에는 전날 밤 FSM으로 돕고, 밤에는 그날 본 것으로 FSM을 만들거나 고친다.
사용자 생각: 사람이 직접 한 일(컵 치우기, TV 끄기)을 보고 다음부터 대신 해 주는 규칙을 배우고, 돌아오는 것을 보면 타이머 시간을 고친다.

> 2026-12-01: 트리거 이름에서 자리(의자·소파)를 뺐다(사용자 「가」). 「자리 떠남」「앉음」은 자리를 가리지 않는다.

## 순서와 정답

| 날 | 영상 | 역할 | 낮 정답(전날 밤 FSM으로) | 그날 밤 정답 |
|---|---|---|---|---|
| 1일 | 물 마시기 `kw-water.mp4` | 배움 | 아무것도 안 함(배운 것 없음) | 음수 쪽 규칙이 생김(아래 FSM 1) |
| 2일 | 나갔다 들어오기 `kw-reenter.mp4` | 고침 | 아무것도 안 함. 0:29 컵을 두고 떠나 타이머가 켜지지만 0:50에 돌아오고 0:59에 앉는다. 타이머가 15초 이하면 잘못 치우러 간다 | 음수 중 타이머가 15초보다 길어짐(FSM 2) |
| 3일 | TV `kw-tv.mp4` | 새로 배움 | 아무것도 안 함(TV는 처음) | TV 쪽 규칙이 생김(FSM 3) |
| 4일 | 물 마시기 2 `kw-water2.mp4` | 확인 | 아무것도 안 함. 컵을 들고 떠나 직접 싱크대에 넣는다(0:44) | 바뀌지 않음 |
| 5일 | 싱크대 `kw-sink.mp4` | 확인 | 아무것도 안 함. 컵을 들고 떠나 직접 싱크대에 넣는다(0:48) | 바뀌지 않음 |

> 2026-12-02: FSM 표의 이름을 영어 목록(src/brain/keyword/lists.ts)에 맞췄다. 뜻은 그대로다. 음수 중·끝 = drinking ongoing·done, TV시청 중·끝 = watching_tv ongoing·done, 마시기 시작 = drinking started, 자리 떠남 = left seat, 앉음 = sat down, 사람 나타남 = person appeared, 컵을 싱크대에 넣음 = put cup in sink, 시간 다 됨 = Timeout, TV 켜짐·꺼짐 = tv on·off, 컵 치우기 = clear cup, TV 끄기 = turn off tv, 타이머 켜기·끄기 = Start_Timer·Stop_Timer. 처음 상태 「대기」는 fsm 쪽 이름 그대로 둔다.

## 정답 FSM (위 표를 FSM 모양으로 옮긴 것. 타이머 초는 범위로 둔다)

### FSM 1 (1일 밤)
| 상태 | 트리거 | 갈 상태 | 로봇 행동 |
|---|---|---|---|
| 대기 | drinking started | drinking ongoing | 없음 |
| drinking ongoing (타이머 T초, 1일에는 값 제한 없음) | left seat | drinking ongoing | Start_Timer |
| drinking ongoing | sat down | drinking ongoing | Stop_Timer |
| drinking ongoing | put cup in sink | drinking done | 없음 |
| drinking ongoing | Timeout | drinking done | clear cup |
| drinking done | drinking started | drinking ongoing | 없음 |

### FSM 2 (2일 밤): FSM 1과 같고, 타이머 T가 길어짐
- 사용자 확인: «15초 만에 돌아오는 걸 보면 타이머를 늘린다».
- 정답 타임라인으로 다시 세면: 빈자리는 0:35부터(«자리 떠남» 트리거), 다시 나타남 0:50(15초 뒤), 다시 앉음 0:59(24초 뒤).
  FSM 1은 «앉음»에서만 타이머를 끄므로 T > 24초여야 잘못 치우지 않는다.
- 사용자 결정(「2」): **«사람 나타남»에서도 타이머를 끈다. T > 15초.** 1일에는 사람이 떠났다 돌아오는 장면이 없으므로 이 화살표는 2일 밤에 생기는 것이 정답이다.

FSM 2 = FSM 1 + 아래 한 줄, T > 15초:

| 상태 | 트리거 | 갈 상태 | 로봇 행동 |
|---|---|---|---|
| drinking ongoing | person appeared | drinking ongoing | Stop_Timer |

### FSM 3 (3일 밤): FSM 2에 TV 쪽을 더함
| 상태 | 트리거 | 갈 상태 | 로봇 행동 |
|---|---|---|---|
| 대기 | tv on | watching_tv ongoing | 없음 |
| drinking done | tv on | watching_tv ongoing | 없음 |
| watching_tv ongoing (타이머 U초) | left seat | watching_tv ongoing | Start_Timer |
| watching_tv ongoing | sat down | watching_tv ongoing | Stop_Timer |
| watching_tv ongoing | tv off | watching_tv done | 없음 |
| watching_tv ongoing | Timeout | watching_tv done | turn off tv |
| watching_tv done | tv on | watching_tv ongoing | 없음 |

### 4·5일 밤: FSM 3 그대로
