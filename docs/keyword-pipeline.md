# 키워드(장면그래프) 판단 흐름: 지금 상태 (2026-12-02 기준, keyword 세션)

이 문서가 지금 흐름의 기준이다. 왜 그렇게 정했는지는 `docs/keyword-vocab.md`, 실험 결과는 `docs/experiments/`에 있다.
이 문서와 코드가 다르면 코드가 맞는지 먼저 확인하고 이 문서를 고친다.

## 1. 한 줄 요약

사진 AI가 사진 한 장마다 **장면그래프를 바로 답하고**(뒤에서 문장이나 다른 모양을 바꾸지 않는다), 판단 AI가 그 줄의 변화로 상황(활동)과 트리거를 고르고, 코드가 FSM 상태를 옮기고, 밤 AI가 FSM을 만든다.

## 2. 흐름

| 단계 | 누가 | 받는 것 | 내는 것 | 코드 |
|---|---|---|---|---|
| 1. 사진 보기 | 사진 AI(VLM), 키워드 모드 `VLM_FACTS_ONLY=1` | 최근 사진 최대 5장, YOLO 감지 목록 | 가장 새 사진 한 장의 사실: 물건마다 자리·상태, 사람 자세·자리, 사람 → 물건 관계(그 물건의 사실로) | `src/observe/scene.ts` cropPrompt(keyword) |
| 2. 모아 두기 | World State(정오님 코드) | 사진 AI 답, YOLO, 관절, 트윈 | 물건 번호 잇기, 같은 값 2번이면 확정, 지금만 맞는 값은 다음 답에 없으면 지움 | `src/world/state/*` |
| 3. 판단 글 | keyword 쪽 코드 | World State | 장면그래프 줄(아래 3절), 2초마다 | `src/brain/keyword/text.ts` KeywordGraph |
| 4. 낮 판단 | 판단 AI(LLM) | 판단 글, 지금 상태들(켜진 활동마다 + 마지막 상태), 사용자 FSM, 목록 | 켜진 활동마다 상태 하나(목록) + 트리거 하나(목록 안에서) | noonchi-fsm `src/brain/userfsm/pick.ts` |
| 5. FSM 돌리기 | fsm 코드(LLM 없음) | 트리거, 활동마다 상태, 가전 트리거 | 활동마다 상태 이동(여러 활동을 함께 켬), 로봇 행동, 활동마다 타이머 | noonchi-fsm `src/brain/userfsm/run.ts` |
| 6. 밤 FSM | 밤 AI(LLM) | 그날 낮 판단 기록, 로봇 기록, 전날 FSM, 목록 | 사용자 FSM(JSON) | noonchi-fsm `src/brain/userfsm/night.ts` |

모델: 실제로는 사진 AI Qwen3-VL-4B, 판단·밤 AI Qwen3.5-27B(AWS에 올릴 예정). 지금 실험은 사진 AI OpenRouter `openai/gpt-5.4-mini`(생각하기 끔), 판단·밤 AI DeepSeek `deepseek-flash`.

## 3. 판단 글 줄 모양

**2026-12-02 바뀜** (사용자 결정: 사람 속성은 장소만, 물체·가전 속성은 상태와 장소, 장소는 사람·물체 모두 방, 자세는 관계로, 관계는 붙을 물건을 정하지 않고 짧은 설명만):

```
{person}{kitchen}                  사람 줄: 방
{cup_2}{has_contents}{kitchen}     물건·가전 줄: 상태 + 방
{person}{sitting_on}{chair}        관계 줄: 자세 관계(sitting_on·lying_on·standing_at)
{person}{drinking_from}{cup_2}     관계 줄: 사람 → 물건
{person}{holding}{cup_2}
```

| 줄 | 칸 | 채우는 것 |
|---|---|---|
| 사람 줄 `{person}{방}` | 방 | World State 사람 방(트윈). 모르면 `unknown`. 사람이 안 보이면 `{person}{left_seat}{마지막 방}`·`{person}{seat_out_of_view}{마지막 방}`·`{person}{not_visible}{unknown}` |
| 물건·가전 줄 `{물건 번호}{상태}{방}` | 상태 | 사진 AI(contents·open·screen·use). 그릇인데 확정된 내용물이 없으면 `contents_unknown`, 상태가 하나도 없으면 `visible` |
| | 방 | World State 물건·가전 방(트윈). 사진 AI의 놓인 곳(on_table·in_sink)과 사람 자세(standing·sitting·lying)는 판단 글에 쓰지 않는다 |
| 자세 관계 줄 `{person}{sitting_on\|lying_on\|standing_at}{대상}` | 관계·대상 | 사진 AI가 목록 낱말 하나(`sitting_on.chair`·`lying_on.sofa`·`standing_at.sink` 등 12개)로 답한 것을 관계와 대상으로 나눠 씀. 쓰러짐 의심(관절)은 `{person}{fallen_on}{floor}` |
| 관계 줄 `{person}{관계}{물건 번호}` | 관계 | `holding`은 물건 자리 in_hand(또는 관절로 든 물건). 나머지는 사진 AI가 그 물건의 사실로 답한 값 그대로(drinking_from·mouth_on·pouring_into·rinsing·wiping·stirring·cutting·touching·pressing·reaching_into·looking_at) |

아래는 **바뀌기 전** 실제 기록(`runtime/videos/kw-water2.graph2.keywords.md` 영상 29.4초 글 그대로)이다.

```
11:23:49 start {person}{mouth_on}{cup_2}
11:23:49 start {bottle_3}{contents_unknown}{on_table}
11:23:51 end {person}{pouring_into}{cup_2}
11:23:51 start {person}{holding}{cup_2}
11:23:53 end {cup_2}{contents_unknown}{on_table}
[ongoing] {cup_2}{contents_unknown}{in_hand} since 11:23:37 (18s)
[ongoing] {person}{sitting}{unknown} since 11:23:41 (14s)
[ongoing] {person}{mouth_on}{cup_2} since 11:23:49 (6s)
[ongoing] {bottle_3}{contents_unknown}{on_table} since 11:23:49 (6s)
[ongoing] {person}{holding}{cup_2} since 11:23:51 (4s)
```

(바뀌기 전 줄 모양: 사람 줄 `{person}{자세}{사진 AI 자리}`, 물건 줄 장소는 사진 AI 자리, 바라봄은 looked_at.)

시간 규칙:
- 확정: World State가 같은 값이 사진 AI 답 2번 이어 나오면 확정한다. 판단 글은 확정 값만 쓴다.
- 없어짐: 확정 값은 2번 이어 확정 값이 안 나와야 없어진다(Held). 그래서 end 줄은 실제보다 약 2초 늦다.
- `HH:MM:SS start/end <줄>`은 최근 10초 동안 남고 글이 같다. `[ongoing]` 줄은 지금 이어지는 줄이다.
- 낮 판단 코드는 직전 판단 뒤 처음 보인 start·end 줄에만 «(새로)»를 붙이고, 그 줄로만 트리거를 고르게 한다.
- 들은 말은 `HH:MM:SS 사람이 말함: 「…」` 그대로 둔다(말 트리거).

## 4. 문장이 남아 있는 곳 (2026-12-02 점검)

«문장을 키워드로 바꾸는» 단계는 **없다.** 판단 글의 모든 낱말은 사진 AI가 고른 정해진 값이거나, 아래 표의 코드가 채운 값이다. 문장은 아래 세 곳에만 남아 있고, 판단 글로 들어가지 않는다.

| 곳 | 무엇 | 판단에 쓰나 |
|---|---|---|
| 사진 AI 답 `summary`(한 문장), `scene`(방 이름 한 낱말), `household`(TV 자리·시선) | World State 스키마가 꼭 받는 칸이라 키워드 모드에서도 묻는다 | 안 쓴다(판단 글은 heard 변화 말고는 변화 문장을 넣지 않는다) |
| 낮 판단 AI 답 `observation`·`reasoning` | PAM 논문 판단 지시문처럼 관찰·까닭을 한 문장씩 먼저 쓰게 한다 | 안 쓴다(기록에만 남음) |
| 밤 AI 입력의 로봇 기록 줄 | 코드가 만든 정해진 틀 문장(예: «idle에서 left seat: 탈 화살표가 없어 무시») | 밤 AI가 읽는다(틀 문장이라 바꾸기가 아님) |

코드가 스스로 채우는 낱말이 판단 글에 실제로 얼마나 나왔나(graph2 영상 5개, 판단 글 줄 985개):
- `unknown` 433줄. 이 가운데 `[ongoing]` 사람 줄의 장소가 모름인 것이 177줄 중 134줄(76%)이다. 물건 장소 모름은 279줄 중 15줄(5%).
- `contents_unknown` 291줄, `visible` 133줄, `not_visible` 67줄, `left_seat` 55줄.

## 5. 낱말 목록

- 사진 AI 낱말: `src/world/vocab.ts`의 STATES. 키워드 모드에서만 묻는 값은 `keyword: true`(KEYWORD_STATES: 사람이 서 있는 곳 5개, 관계 10개). 관계마다 붙을 수 있는 물건은 `only`.
- 키워드 모드 VLM 물건 목록: 기본(컵·병·맥주 캔·그릇·냄비·라면) + 휴대폰·노트북·책·리모컨·숟가락·포크·칼·칫솔·음식 10종(`src/observe/scene.ts` KEYWORD_FIND).
- 상태·트리거·로봇 행동: `src/brain/keyword/lists.ts`(영어). 상태 20 = 활동 10 × ongoing/done, 트리거 45 = 카메라 32 + 말 5 + 가전 8, 로봇 행동 11.
- 정오님 기본 모드의 VLM 지시문·스키마는 키워드 실험 전과 같다(2026-12-02 비교 확인).

## 6. 지시문

낮·밤 지시문은 한국어판·영어판 두 가지다(noonchi-fsm `--lang ko|en`). 어느 판으로 갈지는 아직 정하지 않았다(아래 8절 실험으로 정한다).

## 7. 알려진 문제 (실제 값)

| 문제 | 실제 값 | 출처 |
|---|---|---|
| 사람 장소가 거의 모름 | `[ongoing]` 사람 줄 76%가 unknown | graph2 기록 |
| 마심을 놓침 | 같은 설정 두 번: 6번 중 5번, 4번 | graph·graph2 |
| 따름을 놓침 | 4번 중 1번 | graph2 |
| TV 바라봄 | 0번 | graph·graph2 |
| 사진 2초 간격 | 입에 댄 순간이 안 찍히면 놓친다 | 모든 실험 |
| 밤 AI가 도움을 지어냄 | «TV 보기 멈춤 → TV 끄기»가 한국어판·영어판 모두에서 나옴 | graph2 다시 돌리기 |
| 밤 AI 답이 들쭉날쭉 | 같은 입력으로 돈 한국어판 두 실행의 3일 밤 FSM이 달랐다(온도 0.3) | graph2-5days-ko 섞임 사고 |

## 8. 실험 규칙 (2026-12-02 사용자 지시 「실험하기 전에 나한테 검사 제대로 맡아」)

1. 실험 계획(입력, 고정할 것, 반복 수, 채점 규칙, 비용)을 먼저 문서로 쓰고 사용자 검사를 받은 뒤 돌린다.
2. 채점 규칙은 돌리기 전에 정한다. 결과를 보고 규칙을 바꾸지 않는다.
3. 비교 실험은 바꾸는 것 하나만 다르게 한다. 앞 단계가 판마다 달라지면(예: 낮 판단이 달라 밤 입력이 달라짐) 그 영향도 따로 본다.
4. 온도가 0이 아닌 단계(밤 AI 0.3)는 한 번으로 결론 내지 않는다.
5. 실행마다 결과 폴더를 따로 쓰고, 돌리기 전에 남아 있는 실행이 없는지 확인한다. 멈춘 실행은 node 프로세스까지 끝났는지 확인한다(2026-12-02: 멈춘 실행이 뒤에서 계속 돌아 한국어판 결과가 섞였다).
6. 비용은 돌리기 전에 단가와 잔액을 확인하고, 끝나고 잔액으로 다시 잰다.

## 9. 실험 기록 위치

| 기록 | 무엇 | 비고 |
|---|---|---|
| `runtime/videos/kw-<영상>.graph.keywords.*` | 장면그래프 1차(영상 5개) | 판단 글 «깜빡임» 버그가 있던 때. World State 기록 없음 |
| `runtime/videos/kw-<영상>.graph2.keywords.*` | 장면그래프 2차(버그 고친 뒤) | `.world.jsonl`로 판단 글을 다시 만들 수 있다(`scripts/keyword-text-rebuild.ts`) |
| noonchi-fsm `runs/userfsm/graph2-5days-en` | 영어판 5일 | 정상 |
| noonchi-fsm `runs/userfsm/graph2-5days-ko2` | 한국어판 5일(다시 돌림) | 정상 |
| noonchi-fsm `runs/userfsm/graph2-5days-ko` | 한국어판 5일 | **두 실행이 섞여 쓰면 안 됨** |
