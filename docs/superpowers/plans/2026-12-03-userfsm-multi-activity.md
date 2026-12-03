# 사용자 FSM 여러 활동 동시 켜기 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 사용자 FSM 러너가 여러 활동(예: TV를 보며 마시기)을 함께 켜 두고, 활동마다 타이머·낮 LLM 맞추기를 따로 하며, 밤 규칙(「~ done」 화살표는 같은 활동에서만)과 활동마다 상태를 답하는 낮 지시문을 갖게 한다.

**Architecture:** `run.ts`의 상태 하나(`state`)를 「켜진 활동 → 그 활동 상태」 Map + 마지막으로 들어간 상태(`state`, 뜻 유지)로 넓힌다. 신호는 출발 상태들(켜진 활동들의 상태 + 마지막 상태)에서 찾고, 화살표는 도착 상태의 활동만 바꾼다. 타이머·lastSaid는 활동마다 Map이다. 낮 답(`pick.ts`)은 `state` 칸에 목록을 받고(글 하나도 그대로 받음), 계약·버스 스키마·노드·대시보드는 새 칸을 더하기만 한다.

**Tech Stack:** TypeScript(ESM, Node 22), vitest, zod 버스 스키마(`src/bus/topics.ts`), React 대시보드(`ui/`).

**Spec:** `docs/superpowers/specs/2026-12-03-userfsm-multi-activity.md` (한국어, 이 계획의 최종 근거. 실행자는 둘 다 읽는다)

## Global Constraints

명세 「지켜야 할 것」 그대로:
- 활동이 하나뿐인 지금까지의 흐름(물 마시기 한 가지)은 결과가 똑같아야 한다. 있는 시험은 고치지 않고 통과해야 한다. 모양이 바뀌어 꼭 고쳐야 하는 시험은 무엇을 왜 고쳤는지 보고에 적는다.
- 계약(`src/contract/userfsm.ts`)의 `state` 칸은 지우지 않는다(대시보드·저장된 기록이 읽는다). 뜻은 「마지막으로 들어간 상태」로 두고, 켜진 활동 목록을 새 칸으로 더한다.
- 열쇠(API 키)를 코드·명령·로그에 넣지 않는다. 실제 LLM은 부르지 않는다(시험은 가짜 LLM).
- `package-lock.json`, `runs/`는 커밋하지 않는다.

이 저장소의 규칙:
- 모든 명령은 `C:/Users/david/Desktop/소웨공/noonchi-multi`(가지 `feat/userfsm-multi-activity`)에서 돌린다.
- 코드 주석은 한국어로, 지금 파일 말투(「~다」, 근거 문서·날짜를 괄호로)를 따른다. 새 추상화(클래스·모듈)를 만들지 않는다.
- 시험 하나 돌리기: `npx vitest run tests/<파일>.test.ts`. 사용자 FSM 시험 전부: `npx vitest run tests/userfsm-`. 타입 검사: `npx tsc --noEmit`.
- `npm test`는 쓰지 않는다: 뒤에 `npm --prefix ui test`가 붙는데 이 worktree는 sparse checkout이라 `ui/tests`가 없고 `ui/node_modules`도 없다(Task 7만 따로 다룬다).
- `scripts/userfsm-replay.ts`는 실제 LLM을 부른다(돈이 든다). 돌리지 않는다.

## Rulings (이 계획이 정한 것과 까닭)

1. **러너 모양.** `state`는 그대로 public 필드이고 뜻은 「마지막으로 들어간 상태」(처음 `idle`)다. 까닭: 계약·대시보드가 읽고, 시험(`tests/userfsm-pick.test.ts:210`, `tests/userfsm-act.test.ts:49,323`)이 `runner.state = …`로 직접 넣는다. 새로 `readonly activities: Map<활동, 상태>`(켜진 「~ ongoing」 활동만, 넣은 차례; 「~ done」에 들어가면 빠지고, 다시 「~ ongoing」이면 맨 뒤로 들어감), `private timers: Map<활동, Timer>`, `private lastSaid: Map<활동, 상태>`(판단마다 통째로 바꿈)를 둔다.
2. **출발 상태 `fromStates()`** = 켜진 활동들의 상태(넣은 차례) + `state`(맨 뒤), 겹치면 한 번. 신호 찾기·낮 지시문 「[지금 상태]」(쉼표로 이음)에 쓴다. 활동 하나 흐름에서는 `[state]`와 같아 지시문 글도 같다.
3. **`timerEnd()`** = 세는 중인 타이머들 중 가장 이른 끝(없거나 다 멈췄으면 null). 까닭: `node.ts` arm/ring은 가장 이른 끝에 알람을 걸고, ring 뒤 `arm()`이 다음 끝으로 다시 건다 — 고치지 않아도 타이머 여럿이 차례로 운다. 대시보드 남은 초도 가장 가까운 것을 보인다. 활동마다 끝은 새 `timerEnds(): Record<활동, number>`로 낸다(Agent Trace의 「타이머 시작 · N초」가 쓴다).
4. **맞추기 출발 상태.** 말한 상태의 활동 a가 켜져 있으면(또는 `state`의 활동이 a면) 그 활동 자기 상태에서 나가는 화살표만 본다(명세 7). a가 꺼져 있으면(목록에 없는 활동) 마지막으로 들어간 상태(`state`)에서 본다. 까닭: 꺼진 활동은 자기 상태가 없고, 이렇게 해야 main의 시작 화살표 맞추기(`tests/userfsm-run.test.ts:71-80`, `:122-128`)가 그대로다. 꺼진 활동의 「~ done」을 두 번 말하면 main처럼 그 상태로 맞춘다(바꾸는 범위를 줄인다).
5. **「시간 다 됨」 기다림** 예외는 출발 상태 활동의 타이머가 돌 때만 적용한다(main의 「타이머가 있으면」을 활동마다로).
6. **`Happened.activity`는 그 일 앞이나 뒤에 켜진 활동이 둘 이상일 때만 싣는다.** 까닭: 활동이 하나면 상태 이름으로 어느 활동인지 분명하고, 싣지 않아야 활동 하나 흐름의 결과가 글자 하나 다르지 않다(Global Constraints 1). 둘 이상이면 `from`이 다른 활동 상태일 수 있어 밤 AI에게 꼭 필요하다. 값: 화살표를 탄 일(행동·넘김·타이머·이동)은 도착 상태의 활동, 타이머 끝·멈춤은 그 타이머의 활동, 맞추기·모르는 상태는 말한 상태의 활동. `ignore`에는 싣지 않는다.
7. **낮 답 모양.** JSON 칸 이름은 `state` 그대로, 값을 목록(활동마다 상태 하나, 모르면 `[]`)으로 바꾼다. 글 하나(`"state": "drinking ongoing"`)도 지금처럼 받는다. 까닭: 가짜 LLM 시험·녹화 답이 옛 꼴이고, 지시문 시험이 `"reasoning": "<한 문장>", "state":` 글을 본다. 결과(`CameraResult`): 받은 상태가 하나면 `state`(main과 같은 모양), 둘 이상이면 `states`(답 차례), 없으면 둘 다 없음. 목록 안 「unknown」은 말없이 뺀다. 목록 밖 상태는 `목록에 없는 상태: X`, 같은 활동 두 번째는 `한 활동에 상태가 둘: X`로 버린다.
8. **녹화 판단 답 저장소(`recorded.ts`).** 열쇠는 보낸 지시문 전체의 해시라 낮 지시문을 바꾸면 모든 열쇠가 바뀐다: 저장된 `judgments.jsonl` 줄은 더 맞지 않고, 녹화 재생은 처음처럼 LLM을 다시 불러(돈) 새 줄을 더한다. 옮기기(migration)는 하지 않는다. 옛 꼴 답을 받는 파서(7)는 그대로 둔다.
9. **계약.** `UserFsmJudgment`: `state`(마지막 상태)·`said`(말한 상태 하나) 유지, 더함: `said_states?: string[]`(둘 이상일 때), `activities?: Record<string, string>`(판단 뒤 켜진 활동 → 상태, 넣은 차례; 노드는 늘 싣고, 옛 기록 때문에 optional), `timer_ends?: Record<string, number>`(세는 타이머의 활동 → 끝). `UserFsmEvent.activity?: string`. zod(`src/bus/topics.ts`)를 같이 고친다(`Assert<Same<…>>`가 어긋나면 타입 검사가 막는다). `NodeDelivery.userfsm` Pick에 `activities`를 더한다.
10. **밤.** 새 규칙은 RULES 맨 뒤 10번(있는 번호 유지: 밤 시험이 「9. 화살표가 가는 상태는…」를 본다). done 뜻과 여러 활동 설명은 `MEMORY_STRUCTURE`/`MEMORY_STRUCTURE_EN`의 첫 줄 뒤 두 줄(BUILD/UPDATE의 `slice(0,7)`/`slice(8)`은 건드리지 않음). `dayLines`는 상태들을 「, 」로 잇고, `happenedLines`는 `activity`가 있으면 줄 앞에 `[활동] `.
11. **러너는 규칙 10을 강제하지 않는다.** 밤 규칙(확인은 `checkFsm`)이고, 러너는 받은 FSM대로 돈다.
12. **대시보드.** 사용자 상태 카드(`userFsmState`)만 고친다: `activities`가 있고 비지 않았으면 그 상태들(「, 」), 아니면 `state`. 까닭: 고치지 않으면 09 흐름(마시다 TV)에서 음수 타이머가 끝난 뒤 카드가 「음수 끝」을 보인다(main은 「TV 시청 중」). 활동 하나면 글이 같다.
13. **고치지 않는 곳.** `exec.ts` 동작(타입 `FsmJudgment`에 `said_states`만 더함), `recorded.ts`, `labels.ts`, `scripts/userfsm-replay.ts`(`replayDay` 모양이 그대로), `node.ts` arm/ring.
14. **고쳐야 하는 있는 시험**(까닭은 각 Task): `userfsm-fsm`(규칙 9→10개), `userfsm-run`(:122-133, :197-199, :203-215, :217-222 — 명세 4·5로 결과가 바뀜과 activity 칸), `userfsm-node`(:205-207 activity 칸), `userfsm-replay`(:45-48 activity 칸), `userfsm-pick`(:85, :102 — 「다른 활동을 시작함」이면 끝난다는 문장이 명세 4·6과 어긋나 바꿈). 그 밖의 시험은 고치지 않는다.

## Review Focus

1. 한 신호가 두 활동의 화살표를 함께 탐(마시며 TV 보다 소파를 떠남): 두 타이머가 따로 켜지고 따로 끝나야 한다 — Task 2 「한 신호로 두 활동의 타이머가 따로 켜지고 따로 끝난다」.
2. 끝난 활동의 화살표가 하루 종일 살아 엉뚱한 활동을 켬: 다른 상태에 들어간 뒤 그 done의 신호는 무시돼야 한다 — Task 2 「끝난 활동은 목록에서 빠지고…」 마지막 단언.
3. 낮 AI가 판단마다 다른 활동만 말함(번갈아): 어느 활동도 맞추지 않아야 한다 — Task 3 「활동마다 두 번 연달아」.
4. 옛 꼴 답(`"state": "…"` 글)·녹화 답: 그대로 읽혀야 한다 — Task 4의 있는 시험 + 「답의 state가 목록이면…」.
5. 다른 활동 상태의 화살표로 잘못 맞춤(켜진 활동의 done을 다른 활동 상태에서 끌어옴): 자기 상태 화살표만 봐야 한다 — Task 2 「켜진 활동을 맞출 때는 그 활동 자기 상태의 화살표만 본다」.

## File Structure

| 파일 | 할 일 |
|---|---|
| `src/brain/userfsm/fsm.ts` | `activityOf`·`isDone` 내보내기, RULES 10번 |
| `src/brain/userfsm/run.ts` | 활동 Map, 출발 상태, 여러 화살표, 활동마다 타이머·맞추기, `Happened.activity`, `saidStates` |
| `src/brain/userfsm/pick.ts` | 낮 지시문(ko·en), 목록 답 파서, 「[지금 상태]」에 상태 여럿 |
| `src/brain/userfsm/night.ts` | done 뜻·여러 활동 설명(ko·en), `dayLines`·`happenedLines` |
| `src/contract/userfsm.ts`, `src/bus/topics.ts`, `src/contract/node-delivery.ts` | 새 칸 |
| `src/brain/userfsm/node.ts`, `src/brain/userfsm/replay.ts` | 출발 상태로 묻기, 새 칸 내기 |
| `src/server/home/node-deliveries.ts`, `src/server/home/trace.ts` | `activities` 싣기, 활동마다 타이머 초 |
| `src/brain/userfsm/exec.ts`(타입만), `src/brain/manual/reflection.ts` | 밤 재료에 `said_states` |
| `ui/src/dashboard/user-fsm.ts` | 사용자 상태 카드 |
| `docs/keyword-pipeline.md` | 4·5단계 표 줄 |

---

### Task 1: 활동 이름 함수와 밤 규칙 10번(fsm.ts)

**Files:**
- Modify: `src/brain/userfsm/fsm.ts:222-224` (isDoing 옆), `:229-298` (RULES 끝에 하나)
- Test: `tests/userfsm-fsm.test.ts`

**Interfaces:**
- Produces: `export const isDone: (id: string) => boolean`; `export const activityOf: (id: string) => string` — 「~ ongoing」·「~ done」이면 활동 이름, 그 밖(`idle`, `undone`)은 이름 그대로. RULES 10번(`RULES[9]`).

- [ ] **Step 1: 시험 쓰기.** import에 `activityOf` 더하고, 있는 「지시문은 규칙 9개에 번호를 붙인다」를 `toHaveLength(10)`·제목 「규칙 10개」로 고친다(까닭: 규칙이 하나 늘었다). 새 시험:

```ts
  it("「~ done」으로 가는 화살표는 같은 활동의 상태에서만 나간다(규칙 10, 명세 3)", () => {
    expect(broken((f) => { f.states[0]!.next[3]!.to = "watching_tv done"; }))
      .toContain("화살표 drinking ongoing[3]: 「watching_tv done」로 가는 화살표는 같은 활동의 상태에서만 나간다");
    // 다른 활동의 「~ ongoing」으로 가는 시작 화살표(drinking done → watching_tv ongoing)는 어디서 나가도 된다
    expect(checkFsm(example(), lists)).toEqual([]);
    expect(rulesPrompt(lists).split("\n")[9]).toBe("10. 「<활동> done」으로 가는 화살표는 같은 활동의 상태에서만 나간다(예: watching_tv ongoing → watching_tv done은 되고, drinking ongoing → watching_tv done은 안 된다). 다른 활동의 「<활동> ongoing」으로 가는 화살표는 어느 상태에서 나가도 된다.");
    expect(rulesPrompt(lists, "en").split("\n")[9]).toBe("10. An arrow to \"<activity> done\" leaves only from a state of the same activity (watching_tv ongoing → watching_tv done is fine; drinking ongoing → watching_tv done is not). An arrow to another activity's \"<activity> ongoing\" may leave from any state.");
  });

  it("activityOf: 「~ ongoing」·「~ done」의 활동 이름, 그 밖은 이름 그대로", () => {
    expect(activityOf("watching_tv ongoing")).toBe("watching_tv");
    expect(activityOf("drinking done")).toBe("drinking");
    expect(activityOf("idle")).toBe("idle");
    expect(activityOf("undone")).toBe("undone");
  });
```

- [ ] **Step 2: 실패 확인.** Run: `npx vitest run tests/userfsm-fsm.test.ts` — Expected: FAIL (`activityOf` 없음, 길이 9).
- [ ] **Step 3: 구현.** `isDone`을 export로. 지금 private `activityOf`(「~ ongoing」만 자름)를 위 뜻의 export로 바꾼다(`headWithin`으로 `DOING`/`DONE` 길이만큼 자름) — RULES 2번 check는 ongoing 상태에만 부르므로 결과가 같다. RULES 끝에 규칙 하나: prompt는 ko `「<활동>${DONE}」으로 가는 화살표는 같은 활동의 상태에서만 나간다(예: watching_tv${DOING} → watching_tv${DONE}은 되고, drinking${DOING} → watching_tv${DONE}은 안 된다). 다른 활동의 「<활동>${DOING}」으로 가는 화살표는 어느 상태에서 나가도 된다.`, en `An arrow to "<activity>${DONE}" leaves only from a state of the same activity (watching_tv${DOING} → watching_tv${DONE} is fine; drinking${DOING} → watching_tv${DONE} is not). An arrow to another activity's "<activity>${DOING}" may leave from any state.`; check는 `edges(fsm)` 중 `isDone(e.to) && activityOf(e.to) !== activityOf(s.id)`마다 `화살표 ${where}: 「${e.to}」로 가는 화살표는 같은 활동의 상태에서만 나간다`.
- [ ] **Step 4: 통과 확인.** Run: `npx vitest run tests/userfsm-fsm.test.ts tests/userfsm-night.test.ts` — Expected: PASS(밤 시험의 「9. 화살표가 가는 상태는…」도 그대로).
- [ ] **Step 5: 커밋.** `git add src/brain/userfsm/fsm.ts tests/userfsm-fsm.test.ts && git commit -m "Add the night rule that arrows to an activity's done leave from that activity"`

---

### Task 2: 러너 — 켜진 활동, 출발 상태, 여러 화살표, 활동마다 타이머·맞추기(run.ts)

**Files:**
- Modify: `src/brain/userfsm/run.ts` (머리 주석 1-8, `Happened`, `UserFsmRunner` 전체)
- Test: `tests/userfsm-run.test.ts` (새 시험 + 있는 시험 4곳), `tests/userfsm-node.test.ts:205-207`, `tests/userfsm-replay.test.ts:45-48`

**Interfaces:**
- Consumes: Task 1 `activityOf`, `isDoing`(이미 export).
- Produces:
  - `Happened` 에 `activity?: string` (Ruling 6).
  - `UserFsmRunner`: `state: string`(마지막으로 들어간 상태), `readonly activities: Map<string, string>`, `fromStates(): string[]`, `timerEnd(): number | null`(가장 이른 끝), `timerEnds(): Record<string, number>`(세는 타이머만, 활동 → 끝). `camera`·`clock`·`appliance` 모양 그대로.

- [ ] **Step 1: 시험 쓰기 — 있는 시험 고치기.** 이 넷은 명세 4(앞 활동은 그 done으로만 끝남)·5(타이머 끝은 그 활동의 지금 상태가 켠 상태면 Timeout 화살표대로 옮김)로 결과가 바뀌고, 활동이 둘 켜져 activity 칸이 붙는다:
  - `tests/userfsm-run.test.ts:122-133` 를 바꾼다:

```ts
  it("타이머가 돌아도 다른 활동을 두 번 말하면 바로 돕는 화살표(tv on / clear cup)로 맞추고 음수는 켜진 채다. 음수 타이머는 계속 돌아 0:14에 음수를 그 Timeout 화살표대로 끝낸다(명세 4·5)", () => {
    const r = drinkingThenLeft();
    r.camera(cam(6, "none", "watching_tv ongoing"));
    expect(r.camera(cam(8, "none", "watching_tv ongoing"))).toEqual([
      { t: s(8), kind: "action", trigger: "align", action: "clear cup", activity: "watching_tv" },
      { t: s(8), kind: "move", trigger: "align", from: "drinking ongoing", to: "watching_tv ongoing", activity: "watching_tv" },
    ]);
    expect(r.camera(cam(20, "none", "watching_tv ongoing"))).toEqual([
      { t: s(14), kind: "action", trigger: "Timeout", action: "clear cup", activity: "drinking" },
      { t: s(14), kind: "move", trigger: "Timeout", from: "drinking ongoing", to: "drinking done", activity: "drinking" },
    ]);
    expect(r.state).toBe("drinking done");
    expect([...r.activities]).toEqual([["watching_tv", "watching_tv ongoing"]]);
  });
```

  - `:198` day09의 맞추기 줄에 `activity: "watching_tv"`를 더한다.
  - `:203-215` 를 바꾼다(제목 「09: 시청 중으로 옮겨도 음수는 켜진 채이고 음수 타이머가 돌아 43초에 음수를 Timeout 화살표대로 끝낸다(clear cup, 음수 끝). 시청은 그대로이고 소파를 떠나면 TV를 끈다」): 44초 기대를 `[{ t: s(43), kind: "action", trigger: "Timeout", action: "clear cup", activity: "drinking" }, { t: s(43), kind: "move", trigger: "Timeout", from: "drinking ongoing", to: "drinking done", activity: "drinking" }]`로, `expect(r.state).toBe("watching_tv ongoing")`를 `expect(r.state).toBe("drinking done"); expect([...r.activities]).toEqual([["watching_tv", "watching_tv ongoing"]]);`로. 42·60·101초 기대는 그대로.
  - `:219` 기대를 `[{ t: s(41), kind: "timer_stop", trigger: "sat down(chair)", activity: "drinking" }]`로.
  - `tests/userfsm-node.test.ts:206` 과 `tests/userfsm-replay.test.ts:46-47` 의 기대 칸마다 `activity: "watching_tv"`를 더한다(「drinking ongoing → tv on → watching_tv ongoing」 뒤 두 활동이 켜진다).

- [ ] **Step 2: 시험 쓰기 — 새 시험.** `tests/userfsm-run.test.ts` 끝(모듈 범위, Task 3도 씀):

```ts
// 여러 활동(명세 2026-12-03): 마시며 TV 보기. Trigger 이름은 src/brain/keyword/triggers.ts
const both = (): UserFsm => ({ states: [
  { id: "drinking ongoing", timerSec: 16, next: [
    { on: ["left seat(sofa)"], action: "Start_Timer", to: "drinking ongoing" },
    { on: ["sat down(sofa)"], action: "Stop_Timer", to: "drinking ongoing" },
    { on: ["Timeout"], action: "clear cup", to: "drinking done" },
    { on: ["put cup in sink"], to: "drinking done" },
    { on: ["tv on"], to: "watching_tv ongoing" },
  ] },
  { id: "drinking done", next: [{ on: ["picked up cup"], to: "drinking ongoing" }] },
  { id: "watching_tv ongoing", timerSec: 10, next: [
    { on: ["left seat(sofa)"], action: "Start_Timer", to: "watching_tv ongoing" },
    { on: ["sat down(sofa)"], action: "Stop_Timer", to: "watching_tv ongoing" },
    { on: ["Timeout"], action: "turn off tv", to: "watching_tv done" },
    { on: ["tv off"], to: "watching_tv done" },
  ] },
  { id: "watching_tv done", next: [{ on: ["tv on"], action: "turn on tv", to: "watching_tv ongoing" }] },
] });
/** 0:02 음수 중으로 맞춤 → 0:03 tv on: 음수는 켜진 채 시청이 더해진다. */
const drinkingThenTv = (fsm = both()) => {
  const r = new UserFsmRunner(fsm);
  r.camera(cam(0, "none", "drinking ongoing"));
  expect(r.camera(cam(2, "none", "drinking ongoing"))).toEqual([{ t: s(2), kind: "align", trigger: "align", from: "idle", to: "drinking ongoing" }]);
  r.appliance({ t: s(3), trigger: "tv on" });
  expect(r.camera(cam(4, "none"))).toEqual([
    { t: s(3), kind: "move", trigger: "tv on", from: "drinking ongoing", to: "watching_tv ongoing", activity: "watching_tv" },
  ]);
  expect([...r.activities]).toEqual([["drinking", "drinking ongoing"], ["watching_tv", "watching_tv ongoing"]]);
  expect(r.state).toBe("watching_tv ongoing");
  expect(r.fromStates()).toEqual(["drinking ongoing", "watching_tv ongoing"]);
  return r;
};

describe("여러 활동을 함께 켜 둔다(명세 2026-12-03)", () => {
  it("TV를 켜도 음수는 켜진 채이고 음수 신호로 음수만 끝난다. 끝난 활동은 목록에서 빠지고, 다른 상태에 들어간 뒤에는 그 done의 신호도 무시한다", () => {
    const r = drinkingThenTv();
    expect(r.camera(cam(6, "put cup in sink"))).toEqual([
      { t: s(6), kind: "move", trigger: "put cup in sink", from: "drinking ongoing", to: "drinking done", activity: "drinking" },
    ]);
    expect([...r.activities]).toEqual([["watching_tv", "watching_tv ongoing"]]);
    expect(r.fromStates()).toEqual(["watching_tv ongoing", "drinking done"]);
    // 마지막으로 들어간 done의 화살표는 산다
    expect(r.camera(cam(8, "picked up cup"))).toEqual([
      { t: s(8), kind: "move", trigger: "picked up cup", from: "drinking done", to: "drinking ongoing", activity: "drinking" },
    ]);
    expect([...r.activities]).toEqual([["watching_tv", "watching_tv ongoing"], ["drinking", "drinking ongoing"]]);
    r.camera(cam(10, "put cup in sink"));
    r.appliance({ t: s(11), trigger: "tv off" });
    // 켜진 활동이 하나뿐이던 일이라 activity 칸이 없다
    expect(r.camera(cam(12, "none"))).toEqual([{ t: s(11), kind: "move", trigger: "tv off", from: "watching_tv ongoing", to: "watching_tv done" }]);
    expect(r.camera(cam(14, "picked up cup"))).toEqual([{ t: s(14), kind: "ignore", trigger: "picked up cup", from: "watching_tv done" }]);
  });

  it("한 신호로 두 활동의 타이머가 따로 켜지고 따로 끝난다. 자리 안 보임이면 둘 다 멈춘다", () => {
    const r = drinkingThenTv();
    expect(r.camera(cam(6, "left seat(sofa)"))).toEqual([
      { t: s(6), kind: "timer_start", trigger: "left seat(sofa)", activity: "drinking" },
      { t: s(6), kind: "timer_start", trigger: "left seat(sofa)", activity: "watching_tv" },
    ]);
    expect(r.timerEnd()).toBe(s(16));
    expect(r.timerEnds()).toEqual({ drinking: s(22), watching_tv: s(16) });
    expect(r.camera(cam(9, "seat out of view"))).toEqual([]);
    expect(r.timerEnd()).toBeNull();
    expect(r.camera(cam(11, "none"))).toEqual([]);
    expect(r.timerEnds()).toEqual({ drinking: s(24), watching_tv: s(18) });
    expect(r.camera(cam(19, "none"))).toEqual([
      { t: s(18), kind: "action", trigger: "Timeout", action: "turn off tv", activity: "watching_tv" },
      { t: s(18), kind: "move", trigger: "Timeout", from: "watching_tv ongoing", to: "watching_tv done", activity: "watching_tv" },
    ]);
    expect(r.timerEnd()).toBe(s(24));
    expect(r.camera(cam(25, "none"))).toEqual([
      { t: s(24), kind: "action", trigger: "Timeout", action: "clear cup" },
      { t: s(24), kind: "move", trigger: "Timeout", from: "drinking ongoing", to: "drinking done" },
    ]);
    expect(r.timerEnd()).toBeNull();
  });

  it("한 신호에 같은 활동으로 가는 화살표가 둘이면 먼저 켜진 활동의 것 하나만 탄다(마지막으로 들어간 상태는 맨 뒤)", () => {
    const r = drinkingThenTv();
    r.appliance({ t: s(5), trigger: "tv off" });
    expect(r.camera(cam(6, "none"))).toEqual([
      { t: s(5), kind: "move", trigger: "tv off", from: "watching_tv ongoing", to: "watching_tv done", activity: "watching_tv" },
    ]);
    r.appliance({ t: s(7), trigger: "tv on" });
    // watching_tv done의 「tv on / turn on tv」는 타지 않는다
    expect(r.camera(cam(8, "none"))).toEqual([
      { t: s(7), kind: "move", trigger: "tv on", from: "drinking ongoing", to: "watching_tv ongoing", activity: "watching_tv" },
    ]);
  });

  it("켜진 활동을 맞출 때는 그 활동 자기 상태의 화살표만 본다(마지막으로 들어간 다른 활동 상태의 화살표는 안 본다)", () => {
    const fsm = both();
    // 규칙 10을 어긴 화살표: 맞추기가 시청 중에서 끌어오면 clear cup이 나온다
    fsm.states[2]!.next.push({ on: ["asked for water"], action: "clear cup", to: "drinking done" });
    const r = drinkingThenTv(fsm);
    r.camera(cam(6, "none", "drinking done"));
    expect(r.camera(cam(8, "none", "drinking done"))).toEqual([
      { t: s(8), kind: "move", trigger: "align", from: "drinking ongoing", to: "drinking done", activity: "drinking" },
    ]);
    expect([...r.activities]).toEqual([["watching_tv", "watching_tv ongoing"]]);
  });

  it("활동의 지금 상태가 켠 상태가 아니면(타이머 중 컵을 싱크대에) 켠 상태의 Stop_Timer 트리거로 멈추고, 끝나면 켠 상태의 Timeout 행동만 한다", () => {
    const start = () => {
      const r = new UserFsmRunner(both());
      r.camera(cam(0, "none", "drinking ongoing"));
      r.camera(cam(2, "none", "drinking ongoing"));
      expect(r.camera(cam(4, "left seat(sofa)"))).toEqual([{ t: s(4), kind: "timer_start", trigger: "left seat(sofa)" }]);
      expect(r.camera(cam(6, "put cup in sink"))).toEqual([{ t: s(6), kind: "move", trigger: "put cup in sink", from: "drinking ongoing", to: "drinking done" }]);
      return r;
    };
    const stopped = start();
    expect(stopped.camera(cam(8, "sat down(sofa)"))).toEqual([{ t: s(8), kind: "timer_stop", trigger: "sat down(sofa)" }]);
    expect(stopped.timerEnd()).toBeNull();
    const ran = start();
    expect(ran.camera(cam(21, "none"))).toEqual([{ t: s(20), kind: "action", trigger: "Timeout", action: "clear cup", from: "drinking ongoing" }]);
    expect(ran.state).toBe("drinking done");
  });
});
```

- [ ] **Step 3: 실패 확인.** Run: `npx vitest run tests/userfsm-run.test.ts` — Expected: FAIL (`r.activities` undefined / `fromStates`·`timerEnds` is not a function, 고친 기대 불일치).

- [ ] **Step 4: 구현(`src/brain/userfsm/run.ts`).** 필드는 Ruling 1, `Timer = { owner: string; edge: Edge | undefined; left: number; since: number | null }`. 정할 것만 적는다:
  - `enter(to)`: `state = to`; `isDoing(to)`이면 `activities.set(activityOf(to), to)`, 아니면 `activities.delete(activityOf(to))`. 타이머는 건드리지 않는다(시연 기준 7절 유지).
  - `activityState(a)` (private): `activities.get(a) ?? (activityOf(state) === a ? state : undefined)`.
  - `fromStates()`: Ruling 2.
  - `handle(x)`: 가전 기록은 그대로. ① 켠 상태가 `fromStates()`에 없는 타이머마다, 켠 상태의 `Stop_Timer` 화살표 `on`에 트리거가 있으면 지우고 `timer_stop`(그 타이머 활동). ② 출발 상태마다(차례대로) 트리거로 탈 첫 화살표를 모으되 도착 활동(`activityOf(e.to)`)이 이미 모인 것이면 뺀다. **다 모은 뒤** 차례로 `take(e, x, out, 출발 상태)`. ③ 탄 것도 멈춘 것도 없으면 `ignore`(from: `state`).
  - `take(edge, x, out, from)`: 활동 `a = activityOf(edge.to)`. `Start_Timer`: `timers.has(a)`면 `skip`, 아니면 `from` 상태의 `timerSec`이 있을 때 `timers.set(a, { owner: from, edge: from 상태의 Timeout 화살표, left: timerSec*1000, since: x.t })` + `timer_start`. `Stop_Timer`: `timers.get(a)?.owner !== from`이면 `skip`, 아니면 지우고 `timer_stop`. 그 밖은 `act`. `edge.to !== from`이면 `move`(from → to) + `enter`. 이 일들은 지역 배열에 모았다가 `enter` 뒤에 Ruling 6대로 한꺼번에 `activity: a`를 달아 `out`에 넣는다.
  - `timeout(t, out)`: 세는 중이고 끝 ≤ t인 타이머가 남는 동안, 끝이 가장 이른 것(같으면 넣은 차례)을 지우고 끝 시각에: `activityState(a) === owner`면 `take(edge, {t: 끝, trigger: TIMEOUT}, out, owner)`, 아니면 `act(…, owner)`(from: 켠 상태, activity는 Ruling 6). `edge`가 없으면 지우기만.
  - `pause`/`resume`: 모든 타이머.
  - `align(x, out)` (이 Task는 `x.state` 하나): `twice`·`lastSaid`는 지금처럼(Task 3에서 활동마다로). 두 번이면 `alignOne(said, x.t, out)`: `a = activityOf(said)`, `cur = activityState(a)`; `said === cur`면 끝. `from = cur ?? state`(Ruling 4). FSM에 없으면 `unknown_state`(from, to: said). `next = from 상태의 next`; `timers.has(activityOf(from))`이고 `next`에 `Timeout`으로 `said`에 가는 화살표가 있으면 끝(기다림, Ruling 5). `said`로 가는 Timeout 아닌 화살표가 있으면 `take(edge, {t, trigger: ALIGN}, out, from)`, 없으면 `enter(said)` 뒤 `align`(from, to: said). activity 칸은 Ruling 6(앞 크기와 `enter` 뒤 크기 중 큰 쪽이 2 이상일 때).
  - `timerEnd()`/`timerEnds()`: Ruling 3. 지금 private `current()`는 `from` 상태를 찾는 private 함수(예: `stateOf(id)`)로 바꾼다.
  - 머리 주석(1-8줄)과 `Happened` 주석을 여러 활동 뜻으로 고친다(명세 날짜와 Ruling 6 까닭 포함).

- [ ] **Step 5: 통과 확인.** Run: `npx vitest run tests/userfsm-` — Expected: PASS(새 시험·고친 4곳 포함, `userfsm-act`·`userfsm-versions`·`userfsm-night`·`userfsm-pick`은 고치지 않고 통과). 이어서 `npx tsc --noEmit` — Expected: 오류 없음.
- [ ] **Step 6: 커밋.** `git add src/brain/userfsm/run.ts tests/userfsm-run.test.ts tests/userfsm-node.test.ts tests/userfsm-replay.test.ts && git commit -m "Keep several user activities on at once in the user FSM runner"`

---

### Task 3: 러너 — 활동마다 말한 상태로 맞추기(run.ts)

**Files:**
- Modify: `src/brain/userfsm/run.ts` (`CameraResult`, `align`, `lastSaid`)
- Test: `tests/userfsm-run.test.ts`

**Interfaces:**
- Consumes: Task 2 `alignOne`(private), `both`/`drinkingThenTv`(시험 모듈 범위).
- Produces: `export interface CameraResult extends Trigger { state?: string; states?: readonly string[] }` — `state`는 말한 상태 하나(옛 뜻 그대로), `states`는 둘 이상(답 차례). `export function saidStates(x: Pick<CameraResult, "state" | "states">): readonly string[]` — `states`가 있으면 그것, 아니면 `state` 하나짜리, 둘 다 없으면 `[]`. Task 4·5·6이 쓴다.

- [ ] **Step 1: 시험 쓰기.** import에 `saidStates` 더하고 끝에:

```ts
describe("낮 LLM이 활동마다 말한 상태로 맞춘다(명세 7·8)", () => {
  it("saidStates: 목록이 있으면 목록, 아니면 상태 하나, 없으면 빈 목록", () => {
    expect(saidStates({ states: ["drinking done", "watching_tv ongoing"] })).toEqual(["drinking done", "watching_tv ongoing"]);
    expect(saidStates({ state: "drinking ongoing" })).toEqual(["drinking ongoing"]);
    expect(saidStates({})).toEqual([]);
  });

  it("활동마다 두 번 연달아 같은 답이면 그 활동만 맞춘다. 이미 그 상태인 활동은 그대로", () => {
    const r = drinkingThenTv();
    expect(r.camera({ t: s(6), trigger: "none", states: ["drinking done", "watching_tv ongoing"] })).toEqual([]);
    expect(r.camera({ t: s(8), trigger: "none", states: ["drinking done", "watching_tv ongoing"] })).toEqual([
      { t: s(8), kind: "move", trigger: "align", from: "drinking ongoing", to: "drinking done", activity: "drinking" },
    ]);
    expect([...r.activities]).toEqual([["watching_tv", "watching_tv ongoing"]]);
  });

  it("판단마다 다른 활동만 말하면(번갈아) 어느 활동도 맞추지 않는다: lastSaid는 활동마다이고 판단마다 새로 쓴다", () => {
    const r = drinkingThenTv();
    expect(r.camera({ t: s(6), trigger: "none", state: "drinking done" })).toEqual([]);
    expect(r.camera({ t: s(8), trigger: "none", state: "watching_tv done" })).toEqual([]);
    expect(r.camera({ t: s(10), trigger: "none", state: "drinking done" })).toEqual([]);
    expect(r.camera({ t: s(12), trigger: "none", states: ["drinking done", "watching_tv done"] })).toEqual([
      { t: s(12), kind: "move", trigger: "align", from: "drinking ongoing", to: "drinking done", activity: "drinking" },
    ]);
  });

  it("목록에 없는 활동을 두 번 말하면 들이고(FSM에 없으면 unknown_state 기록), 빈 답(사람이 안 보임)이면 아무 활동도 바꾸지 않는다", () => {
    const r = new UserFsmRunner(both());
    r.camera(cam(0, "none", "drinking ongoing"));
    r.camera(cam(2, "none", "drinking ongoing"));
    const said = ["drinking ongoing", "reading ongoing", "watching_tv ongoing"];
    expect(r.camera({ t: s(4), trigger: "none", states: said })).toEqual([]);
    expect(r.camera({ t: s(6), trigger: "none", states: said })).toEqual([
      { t: s(6), kind: "unknown_state", trigger: "align", from: "drinking ongoing", to: "reading ongoing" },
      { t: s(6), kind: "move", trigger: "align", from: "drinking ongoing", to: "watching_tv ongoing", activity: "watching_tv" },
    ]);
    expect(r.camera({ t: s(8), trigger: "person disappeared" })).toEqual([{ t: s(8), kind: "ignore", trigger: "person disappeared", from: "watching_tv ongoing" }]);
    expect(r.camera({ t: s(10), trigger: "none" })).toEqual([]);
    expect([...r.activities]).toEqual([["drinking", "drinking ongoing"], ["watching_tv", "watching_tv ongoing"]]);
  });
});
```

- [ ] **Step 2: 실패 확인.** Run: `npx vitest run tests/userfsm-run.test.ts` — Expected: FAIL (`saidStates` 없음; `states` 답을 무시해 맞추지 않음).
- [ ] **Step 3: 구현.** `lastSaid`를 `Map<string, string>`(활동 → 말한 상태)으로. `align(x, out)`: `said = saidStates(x)`; 앞 Map을 들고 `lastSaid`를 이번 답으로 통째로 바꾼 뒤(`activityOf`로 열쇠), 이번 답의 상태마다 차례로 앞 Map의 그 활동 값과 같으면 `alignOne`. `alignOne`은 Task 2 그대로. `CameraResult` 주석에 두 칸 뜻을 적는다.
- [ ] **Step 4: 통과 확인.** Run: `npx vitest run tests/userfsm-` — Expected: PASS. `npx tsc --noEmit` — 오류 없음.
- [ ] **Step 5: 커밋.** `git add src/brain/userfsm/run.ts tests/userfsm-run.test.ts && git commit -m "Align each user activity on its own two matching day answers"`

---

### Task 4: 낮 지시문과 답 읽기 — 활동마다 상태(pick.ts)

**Files:**
- Modify: `src/brain/userfsm/pick.ts` (머리 주석, `systemPrompt` 44-160, `messages` 186-193, `pick` 196-240)
- Test: `tests/userfsm-pick.test.ts` (새 시험 + :85, :102 고침)

**Interfaces:**
- Consumes: Task 1 `activityOf`; Task 3 `CameraResult.states`.
- Produces: `messages(text: string, current: string | readonly string[], fsm?: UserFsm): PamMessage[]`, `pick(text: string, t: number, current: string | readonly string[], fsm?: UserFsm): Promise<Picked>` — 목록이면 「, 」로 이어 「[지금 상태]」/「[Current state]」에 쓴다. `Picked.result`는 Ruling 7.

- [ ] **Step 1: 시험 쓰기 — 있는 시험 2곳.** `:85`의 문장을 `"활동은 그 안의 짧은 멈춤에도 이어진다: 한 모금 사이에 컵을 내려놓고 자리에 그대로 있으면 아직 마시는 중이다. 다른 활동을 시작해도 앞 활동은 done이 될 때까지 이어진다."`로, `:102`를 `"An activity goes on through short pauses within it: putting the cup down between sips while staying in the seat is still drinking. Starting another activity does not end it; it goes on until it is done."`로 바꾼다(까닭: 옛 문장 「다른 활동을 시작함 → 끝난다」가 명세 4·6과 어긋난다).
- [ ] **Step 2: 시험 쓰기 — 새 시험.**

```ts
describe("활동마다 상태 답(명세 6·7·9)", () => {
  it("지시문: [지금 상태]에 켜진 상태들을 적고, 활동마다 목록으로 답하라 하고, done 뜻과 다시 보일 때를 적는다(한국어판·영어판)", async () => {
    const ko = fakeLlm([say("unknown", "none")]);
    await new TriggerPicker(ko, lists).pick(sitting, s(2), ["drinking ongoing", "watching_tv ongoing"]);
    expect(userText(ko.seen[0]!).split("\n")[0]).toBe("[지금 상태] drinking ongoing, watching_tv ongoing");
    expect(systemText(ko.seen[0]!)).toContain("- 「<활동> done」: 그 활동이 남긴 것이 정리됨(컵을 치움·버림, TV 끔, 그릇 치움). 남기는 게 없는 활동(using_phone, reading, resting 등)은 멈춤.");
    expect(systemText(ko.seen[0]!)).toContain("- 잠깐 내려놓거나 한 모금 쉬는 것은 done이 아니다(예: TV를 보며 가끔 마시는 동안 put down cup·drinking stopped만으로 drinking done이라 하지 않는다).");
    expect(systemText(ko.seen[0]!)).toContain("- 사람이 다시 보이면 지금 보이는 대로 활동마다 다시 답한다.");
    expect(systemText(ko.seen[0]!)).toContain('"state": ["<활동마다 상태 하나>", "..."]');
    const en = fakeLlm([say("unknown", "none")]);
    await new TriggerPicker(en, lists, { lang: "en" }).pick(sitting, s(2), ["drinking ongoing", "watching_tv ongoing"]);
    expect(userText(en.seen[0]!).split("\n")[0]).toBe("[Current state] drinking ongoing, watching_tv ongoing");
    expect(systemText(en.seen[0]!)).toContain("- \"<activity> done\": what the activity left behind has been cleared away (the cup taken away or thrown out, the TV turned off, the dishes cleared).");
    expect(systemText(en.seen[0]!)).toContain('"state": ["<one state per activity>", "..."]');
  });

  it("답의 state가 목록이면 활동마다 받는다: 둘 이상은 states, 하나는 state, 빈 목록은 상태 없음. 목록 밖·같은 활동의 둘째는 버리고 unknown은 뺀다", async () => {
    const ans = (state: unknown) => JSON.stringify({ state, trigger: "none" });
    const p = new TriggerPicker(fakeLlm([
      ans(["drinking done", "watching_tv ongoing"]), ans(["drinking ongoing"]), ans([]),
      ans(["reading ongoing", "drinking ongoing", "drinking done", "unknown"]),
    ]), lists);
    expect(await p.pick("", s(0), "idle")).toEqual({ result: { t: s(0), trigger: "none", states: ["drinking done", "watching_tv ongoing"] }, raw: ans(["drinking done", "watching_tv ongoing"]), rejected: [] });
    expect((await p.pick("", s(2), "idle")).result).toEqual({ t: s(2), trigger: "none", state: "drinking ongoing" });
    const empty = await p.pick("", s(4), "idle");
    expect(empty.result).toEqual({ t: s(4), trigger: "none" });
    expect(empty.rejected).toEqual([]);
    const mixed = await p.pick("", s(6), "idle");
    expect(mixed.result).toEqual({ t: s(6), trigger: "none", state: "drinking ongoing" });
    expect(mixed.rejected).toEqual(["목록에 없는 상태: reading ongoing", "한 활동에 상태가 둘: drinking done"]);
  });
});
```

- [ ] **Step 3: 실패 확인.** Run: `npx vitest run tests/userfsm-pick.test.ts` — Expected: FAIL (지시문 문장 없음, 목록 답을 `목록에 없는 상태: …`로 버림).
- [ ] **Step 4: 구현 — 지시문(정한 글 그대로).** 한국어판:
  - 105줄 첫 문장: `너는 집 안 생활을 돕는 가사 로봇의 «상황 판단» 부분이다. 2초마다 사람이 하는 활동마다 지금 상태와, 방금 새로 일어난 변화(트리거) 하나를 고른다.`
  - 112줄: `- [지금 상태]: 로봇이 지금 알고 있는 사람의 상태. 켜진 활동마다 하나와 마지막으로 들어간 상태를 쉼표로 적는다. 맨 처음은 «${IDLE}»다.`
  - 128줄: `- 상태는 이 목록에서만 고른다: ${states.join(", ")}` 뒤에 두 줄: `- 사람은 여러 활동을 함께 할 수 있다(예: TV를 보며 마심). [지금 상태]의 활동마다(${IDLE} 빼고) 지금 상태를 하나씩 답한다: «<활동> ongoing» 또는 «<활동> done». 한 활동에는 상태 하나만 답한다.` / `- [지금 상태]에 없는 활동이라도 사람이 지금 그 활동을 하는 것이 관찰로 보이면 그 «<활동> ongoing»을 더해 답한다.`
  - 131줄을 둘로: `- 「<활동> done」: 그 활동이 남긴 것이 정리됨(컵을 치움·버림, TV 끔, 그릇 치움). 남기는 게 없는 활동(using_phone, reading, resting 등)은 멈춤.` / `- 잠깐 내려놓거나 한 모금 쉬는 것은 done이 아니다(예: TV를 보며 가끔 마시는 동안 put down cup·drinking stopped만으로 drinking done이라 하지 않는다).`
  - 133줄: Step 1의 새 문장. 그 뒤 한 줄: `- 사람이 다시 보이면 지금 보이는 대로 활동마다 다시 답한다. 안 보이던 동안 없어진 줄(«end <줄>»)도 본다: 예를 들어 컵이 없어졌으면 drinking done이다.`
  - 134줄은 그대로. 135줄: `- 사람이 안 보이거나 어떤 활동의 상태를 관찰로 가릴 수 없으면 그 활동은 답하지 않는다. 답할 활동이 하나도 없으면 빈 목록 []이다.`
  - 159줄: `{"observation": "<한 문장>", "reasoning": "<한 문장>", "state": ["<활동마다 상태 하나>", "..."], "trigger": "<트리거 또는 ${NOTHING}>", "evidence": <근거 또는 null>}`

  영어판(같은 자리, 한글 없이):
  - 48줄: `You are the situation-understanding part of a household robot that helps a person at home. Every 2 seconds you pick the person's current state for each activity and the one change (trigger) that just happened.`
  - 55줄: `- [Current state]: the person's states as the robot knows them now: one per activity that is on, plus the last state entered, separated by commas. It starts as "${IDLE}".`
  - 71줄: `- States only from this list: ${states.join(", ")}` 뒤에: `- A person can do several activities at once (e.g. drinking while watching TV). For each activity in [Current state] (except ${IDLE}), answer its current state: "<activity> ongoing" or "<activity> done". One state per activity.` / `- If the observation shows the person doing an activity that is not in [Current state], add its "<activity> ongoing".`
  - 74줄을 둘로: `- "<activity> done": what the activity left behind has been cleared away (the cup taken away or thrown out, the TV turned off, the dishes cleared). For an activity that leaves nothing behind (using_phone, reading, resting, ...), it means the activity stopped.` / `- Briefly putting something down or pausing between sips is not done (e.g. while drinking now and then during TV, put down cup or drinking stopped alone is not drinking done).`
  - 76줄: Step 1의 새 문장. 그 뒤: `- When the person is visible again, answer again for each activity as it looks now. Also read the lines that ended while the person was away ("end <line>"): e.g. if the cup is gone, drinking done.`
  - 77줄은 그대로. 78줄: `- If the person is not visible, or the observation cannot tell an activity's state, leave that activity out. If no activity can be answered, answer an empty list [].`
  - 102줄: `{"observation": "<one sentence>", "reasoning": "<one sentence>", "state": ["<one state per activity>", "..."], "trigger": "<trigger or ${NOTHING}>", "evidence": <evidence or null>}`

  있는 지시문 시험의 금지 낱말(`clear cup`, `seat out of view`, `left_seat`, `in_sink`, `on_*`, `at_*` …)은 새 글에 없다. 영어판에는 한글이 없어야 한다(`:104`).
- [ ] **Step 5: 구현 — 답 읽기.** 217-218줄: `answer.state`가 배열이면 차례로: `"unknown"`은 뺀다, 글이 아니거나 목록 밖이면 `목록에 없는 상태: ${String(x)}`, 이미 받은 활동이면(`activityOf`) `한 활동에 상태가 둘: ${x}`, 아니면 받는다. 배열이 아니면 지금 코드 그대로(글 하나·unknown·버림). 받은 상태 목록을 `states`(이름이 겹치는 트리거 변수 `said`와 다른 이름)로 들고, 239줄 결과를 `...(states.length === 1 ? { state: states[0] } : states.length > 1 ? { states } : {})`로. `messages`/`pick`의 `currentState`는 Interfaces대로 받는다. 머리 주석의 「지금 상태 + 트리거」를 「켜진 활동마다 상태 + 트리거」로, 옛 꼴 답(글 하나)을 받는 까닭(가짜 LLM·녹화 답, Ruling 8: 지시문이 바뀌어 녹화 답 열쇠가 바뀜)을 적는다.
- [ ] **Step 6: 통과 확인.** Run: `npx vitest run tests/userfsm-` — Expected: PASS(`userfsm-pick-safety`·`userfsm-keyword-text`는 고치지 않고 통과). `npx tsc --noEmit` — 오류 없음.
- [ ] **Step 7: 커밋.** `git add src/brain/userfsm/pick.ts tests/userfsm-pick.test.ts && git commit -m "Ask the day judge for a state per active activity"`

---

### Task 5: 밤 지시문 — done 뜻, 여러 활동, 활동 붙은 기록(night.ts)

**Files:**
- Modify: `src/brain/userfsm/night.ts` (`dayLines` 34-44, `happenedLines` 47-75, `MEMORY_STRUCTURE` 93-105, `MEMORY_STRUCTURE_EN` 178-190)
- Test: `tests/userfsm-night.test.ts`

**Interfaces:**
- Consumes: Task 3 `saidStates`, `Happened.activity`; Task 1 규칙 10(`rulesPrompt`이 이미 넣음).
- Produces: `dayLines`·`happenedLines`·`nightMessages` 모양 그대로.

- [ ] **Step 1: 시험 쓰기.**

```ts
  it("여러 활동: 낮 기록은 활동마다 상태를 「, 」로 잇고, 로봇 기록은 바꾼 활동을 줄 앞에 적는다. 지시문은 done 뜻·여러 활동·규칙 10을 준다", () => {
    const day = [
      { t: s(0), trigger: "none", states: ["drinking ongoing", "watching_tv ongoing"] },
      { t: s(2), trigger: "none", states: ["drinking ongoing", "watching_tv ongoing"] },
      { t: s(4), trigger: "tv off", state: "drinking ongoing" },
    ];
    expect(dayLines(day)).toEqual([
      "21:00:00 | 상태 drinking ongoing, watching_tv ongoing | 트리거 none",
      "21:00:04 | 상태 drinking ongoing | 트리거 tv off",
    ]);
    expect(dayLines(day, 540, "en")[0]).toBe("21:00:00 | state drinking ongoing, watching_tv ongoing | trigger none");
    const moved = [{ t: s(0), kind: "move" as const, trigger: "tv on", from: "drinking ongoing", to: "watching_tv ongoing", activity: "watching_tv" }];
    expect(happenedLines(moved)).toEqual(["21:00:00 | [watching_tv] drinking ongoing → watching_tv ongoing (tv on)"]);
    expect(happenedLines(moved, 540, "en")).toEqual(["21:00:00 | [watching_tv] drinking ongoing → watching_tv ongoing (tv on)"]);
    const ko = texts(nightMessages(firstDay()));
    expect(ko).toContain("10. 「<활동> done」으로 가는 화살표는 같은 활동의 상태에서만 나간다");
    expect(ko).toContain("- 여러 활동이 함께 켜져 있을 수 있다(예: TV를 보며 마심).");
    expect(ko).toContain("- 「<활동> done」은 그 활동이 남긴 것이 정리됨이다(컵을 치움·버림, TV 끔, 그릇 치움).");
    expect(ko.indexOf("# 기억의 모양")).toBeLessThan(ko.indexOf("- 여러 활동이 함께 켜져 있을 수 있다"));
    const en = texts(nightMessages(firstDay(), 540, "en"));
    expect(en).toContain("10. An arrow to \"<activity> done\" leaves only from a state of the same activity");
    expect(en).toContain("- Several activities can be on at once (e.g. drinking while watching TV).");
    expect(en).toContain("- \"<activity> done\" means what the activity left behind has been cleared away");
  });
```

- [ ] **Step 2: 실패 확인.** Run: `npx vitest run tests/userfsm-night.test.ts` — Expected: FAIL (`states`를 안 읽어 「상태 unknown」, 줄 앞 활동 없음, 지시문 줄 없음).
- [ ] **Step 3: 구현.**
  - `dayLines`: 줄마다 `key = saidStates(d).join(", ")`(빈 목록이면 `undefined`)로 바꿔 지금 `d.state` 자리(앞 줄과 견주기·출력 `?? UNKNOWN_STATE`)에 쓴다 — 상태 하나면 지금과 글자까지 같다.
  - `happenedLines`: 만든 글 앞에 `h.activity`가 있으면 `[${h.activity}] `(ko·en 같음).
  - `MEMORY_STRUCTURE` 첫 항목(「- 사람의 하루를 활동 단위로…」) 바로 뒤에 두 줄:
    - `- 여러 활동이 함께 켜져 있을 수 있다(예: TV를 보며 마심). 화살표는 갈 상태의 활동만 바꾸고 출발 상태의 활동은 그대로 둔다. 활동은 그 활동의 「<활동> done」으로 갈 때만 끝난다. [오늘 로봇 기록]에서 줄 앞 «[활동]»은 그 줄이 바꾼 활동이다(활동이 둘 이상 켜졌을 때만 붙는다).`
    - `- 「<활동> done」은 그 활동이 남긴 것이 정리됨이다(컵을 치움·버림, TV 끔, 그릇 치움). 남기는 게 없는 활동(using_phone, reading, resting 등)은 멈춤이다. 잠깐 내려놓거나 한 모금 쉬는 것은 done이 아니다(예: TV를 보며 가끔 마시는 동안 put down cup·drinking stopped로 done에 가면 안 된다). 어느 트리거로 done에 가는지는 오늘 기록을 보고 정한다.`
  - `MEMORY_STRUCTURE_EN` 같은 자리:
    - `- Several activities can be on at once (e.g. drinking while watching TV). An arrow changes only the activity of its next state; the activity of the state it leaves stays on. An activity ends only by going to its own "<activity> done". In [Today's robot record], "[<activity>]" in front of a line is the activity that line changed (shown only while two or more activities are on).`
    - `- "<activity> done" means what the activity left behind has been cleared away (the cup taken away or thrown out, the TV turned off, the dishes cleared). For an activity that leaves nothing behind (using_phone, reading, resting, ...), it means the activity stopped. Briefly putting something down or pausing between sips is not done (e.g. while drinking now and then during TV, do not go to done on put down cup or drinking stopped). Decide from today's record which trigger leads to done.`
  - `BUILD`·`UPDATE`(·`_EN`)는 건드리지 않는다(`slice(0, 7)`/`slice(8)` 자리가 바뀌면 안 된다). 머리 주석에 명세 6(done 뜻만 준다)을 적는다.
- [ ] **Step 4: 통과 확인.** Run: `npx vitest run tests/userfsm-` — Expected: PASS(있는 밤 시험은 고치지 않고 통과). `npx tsc --noEmit` — 오류 없음.
- [ ] **Step 5: 커밋.** `git add src/brain/userfsm/night.ts tests/userfsm-night.test.ts && git commit -m "Tell the night judge what done means and which activity each record changed"`

---

### Task 6: 계약·버스·노드·재생·서버 잇기

**Files:**
- Modify: `src/contract/userfsm.ts`, `src/bus/topics.ts:305-309`, `src/contract/node-delivery.ts:27`, `src/brain/userfsm/node.ts:142-158,173-183`, `src/brain/userfsm/replay.ts:29`, `src/server/home/node-deliveries.ts:17-21`, `src/server/home/trace.ts:121-123`, `src/brain/userfsm/exec.ts:21`(타입만), `src/brain/manual/reflection.ts:249`
- Test: `tests/userfsm-node.test.ts`, `tests/userfsm-trace.test.ts`, `tests/node-delivery-relations.test.ts`, `tests/userfsm-versions.test.ts`

**Interfaces:**
- Consumes: Task 2 `fromStates()`·`activities`·`timerEnd()`·`timerEnds()`·`Happened.activity`; Task 3 `CameraResult.states`; Task 4 `pick(…, current: string | readonly string[])`; Task 5 `dayLines`.
- Produces (Ruling 9):
  - `UserFsmEvent.activity?: string`
  - `UserFsmJudgment`: `said_states?: string[]`, `activities?: Record<string, string>`, `timer_ends?: Record<string, number>` (`state`·`said`·`timer_end_ms` 뜻 그대로, 주석에 「state = 마지막으로 들어간 상태」)
  - zod: 사건에 `activity: z.string().optional()`, 판단에 `said_states: z.array(z.string()).optional()`, `activities: z.record(z.string(), z.string()).optional()`, `timer_ends: z.record(z.string(), at).optional()`
  - `NodeDelivery.userfsm`: Pick에 `"activities"`
  - `FsmJudgment.said_states?: readonly string[]`

- [ ] **Step 1: 시험 쓰기.**
  - `tests/userfsm-node.test.ts` 「사용자 FSM 판단 노드」 describe 안:

```ts
  it("여러 활동: 활동마다 말한 상태로 맞추고, 켜진 활동·말한 상태들·활동마다 타이머 끝을 내며, 다음 판단의 [Current state]에 켜진 상태들을 적는다", async () => {
    const two = JSON.stringify({ observation: "-", reasoning: "-", state: ["drinking ongoing", "watching_tv ongoing"], trigger: "none" });
    const llm = scripted([two, two, say("unknown", "person disappeared", { class: "person", attribute: "place", to: "not_visible" })]);
    const out: Body<"/userfsm/happened">[] = [];
    const judge = new UserFsmJudge({ llm, lists, fsm: () => FSM, offsetMinutes: OFFSET, lang: "en", clock: new VirtualClock(T(0)), publish: (b) => out.push(b) });
    for (const v of [drinking(0), drinking(2), left(4)]) { judge.photo(v); await judge.idle(); }
    expect(out[1]).toMatchObject({ said_states: ["drinking ongoing", "watching_tv ongoing"], state: "watching_tv ongoing",
      activities: { drinking: "drinking ongoing", watching_tv: "watching_tv ongoing" } });
    expect(out[1]!.said).toBeUndefined();
    expect(out[1]!.happened).toEqual([
      { t: T(2), kind: "align", trigger: "align", from: "idle", to: "drinking ongoing" },
      { t: T(2), kind: "move", trigger: "align", from: "drinking ongoing", to: "watching_tv ongoing", activity: "watching_tv" },
    ]);
    expect(userText(llm.seen[2]!)).toContain("[Current state] drinking ongoing, watching_tv ongoing");
    expect(out[2]!.happened).toContainEqual({ t: T(4), kind: "timer_start", trigger: "person disappeared", activity: "drinking" });
    expect(out[2]).toMatchObject({ timer_end_ms: T(14), timer_ends: { drinking: T(14) } });
  });
```

  - `tests/userfsm-trace.test.ts` 끝:

```ts
it("여러 활동: 한 Trigger로 두 활동의 타이머가 켜지면 타이머 시작 줄마다 그 활동 타이머의 초(timer_ends)를 쓴다", () => {
  const fsmRows = rows([judgment({ observed_ms: T(30), trigger: "left seat(chair)", happened: [
    { t: T(30), kind: "timer_start", trigger: "left seat(chair)", activity: "drinking" },
    { t: T(30), kind: "timer_start", trigger: "left seat(chair)", activity: "watching_tv" },
  ], state: "watching_tv ongoing", timer_end_ms: T(40), timer_ends: { drinking: T(46), watching_tv: T(40) } })]).filter((r) => r[1] === "사용자 FSM 판단");
  expect(fsmRows).toEqual([
    ["AGENT", "사용자 FSM 판단", "자리 떠남(의자)", "타이머 시작 · 16초"],
    ["AGENT", "사용자 FSM 판단", "자리 떠남(의자)", "타이머 시작 · 10초"],
  ]);
});
```

  - `tests/node-delivery-relations.test.ts`: 있는 「/userfsm/happened 전달 기록」 시험과 같은 준비(`sessionBus`, `didReceive`, `to: "recorder"` 하나)로 새 시험 「켜진 활동(activities)도 싣는다」: 판단 몸에 `activities: { drinking: "drinking ongoing", watching_tv: "watching_tv ongoing" }`를 더하고 `expect(written[0]).toMatchObject({ userfsm: { activities: { drinking: "drinking ongoing", watching_tv: "watching_tv ongoing" } } })`.
  - `tests/userfsm-versions.test.ts` describe 안:

```ts
  it("여러 활동을 말한 판단(said_states)은 밤의 낮 기록 줄에 활동마다의 상태로 들어간다", async () => {
    const { v } = open();
    v.record({ observed_ms: s(0), trigger: "none", said_states: ["drinking ongoing", "watching_tv ongoing"], happened: [], state: "idle" });
    const llm = fakeLlm([JSON.stringify(V1)]);
    await reflectUserFsm(llm, v, lists, { atMs: s(100) });
    expect(texts(llm.seen[0]!)).toContain("21:00:00 | 상태 drinking ongoing, watching_tv ongoing | 트리거 none");
  });
```

- [ ] **Step 2: 실패 확인.** Run: `npx vitest run tests/userfsm-node.test.ts tests/userfsm-trace.test.ts tests/node-delivery-relations.test.ts tests/userfsm-versions.test.ts` — Expected: FAIL (새 칸 없음, 「[Current state] watching_tv ongoing」, 「타이머 시작 · 10초」 두 번, 타입 오류로 `said_states` 거부 가능).
- [ ] **Step 3: 구현.**
  - 계약·zod·NodeDelivery·FsmJudgment: Interfaces 그대로(주석은 한국어로 뜻·근거 명세).
  - `node.ts`: 판단은 `this.picker.pick(job.text, job.at, this.runner.fromStates(), fsm)`. 판단 뒤 FSM 칸을 만드는 private 함수 하나(예: `after()`: `state`, `activities: Object.fromEntries(this.runner.activities)`, `timer_end_ms`(있으면), `timer_ends`(비지 않았으면))를 `judge()`·`ring()` 두 publish가 같이 쓴다. `judge()` publish에 `...(picked.result.states ? { said_states: [...picked.result.states] } : {})`. arm/ring 알람은 그대로(Ruling 3).
  - `replay.ts`: `picker.pick(x.text, x.t, runner.fromStates(), fsm)`.
  - `node-deliveries.ts`: `userfsm`에 `...(b.activities ? { activities: b.activities } : {})`.
  - `trace.ts` 122줄: 끝 시각을 `(h.activity !== undefined ? j.timer_ends?.[h.activity] : undefined) ?? j.timer_end_ms`로.
  - `reflection.ts` 249줄: `...(j.said_states ? { states: j.said_states } : j.said ? { state: j.said } : {})`.
- [ ] **Step 4: 통과 확인.** Run: `npx vitest run tests/userfsm- tests/node-delivery-relations.test.ts tests/history-record.test.ts tests/camera-evidence.test.ts tests/tv-power-wire.test.ts` — Expected: PASS. `npx tsc --noEmit` — 오류 없음(`TopicBodiesSame` Assert 포함).
- [ ] **Step 5: 커밋.** `git add src/contract/userfsm.ts src/contract/node-delivery.ts src/bus/topics.ts src/brain/userfsm/node.ts src/brain/userfsm/replay.ts src/brain/userfsm/exec.ts src/brain/manual/reflection.ts src/server/home/node-deliveries.ts src/server/home/trace.ts tests/userfsm-node.test.ts tests/userfsm-trace.test.ts tests/node-delivery-relations.test.ts tests/userfsm-versions.test.ts && git commit -m "Publish the active user activities and per-activity timers from the judgment node"`

---

### Task 7: 대시보드 사용자 상태 카드(ui)

**Files:**
- Modify: `ui/src/dashboard/user-fsm.ts:33-39` (`userFsmState`)
- Test: `ui/tests/dashboard/user-fsm-decision.test.tsx`

**Interfaces:**
- Consumes: Task 6 `NodeDelivery.userfsm.activities`.
- Produces: `userFsmState` 모양 그대로(Ruling 12).

- [ ] **Step 1: 화면 시험 준비.** 이 worktree는 sparse checkout이라 `ui/tests`가 없다: `git sparse-checkout add ui/tests`(이 worktree만). `ui/node_modules`가 없으면 `npm --prefix ui ci`(`ui/package-lock.json`을 바꾸지 않는다). 설치를 못 하면(망 없음 등) Step 2·4는 하고 Step 3·5의 실행은 건너뛴 채 보고에 「화면 시험 못 돌림」으로 적는다.
- [ ] **Step 2: 시험 쓰기.** `ui/tests/dashboard/user-fsm-decision.test.tsx` 끝:

```ts
it("사용자 상태 카드: 켜진 활동(activities)이 있으면 그 상태들을, 없거나 비었으면 마지막으로 들어간 상태를 보인다(여러 활동, 명세 2026-12-03)", () => {
  const on = (j: StoredNodeDelivery, activities: Record<string, string>): StoredNodeDelivery => ({ ...j, userfsm: { ...j.userfsm!, activities } });
  expect(userFsmState([on(judged(44, 20, "drinking done"), { watching_tv: "watching_tv ongoing" })])).toBe("TV 시청 중");
  expect(userFsmState([on(judged(40, 19, "watching_tv ongoing", [], at(46)), { drinking: "drinking ongoing", watching_tv: "watching_tv ongoing" })])).toBe("음수 중, TV 시청 중 · 타이머 6초");
  expect(userFsmState([on(judged(36, 12, "drinking done"), {})])).toBe("음수 끝");
});
```

- [ ] **Step 3: 실패 확인.** Run: `npm --prefix ui test -- tests/dashboard/user-fsm-decision.test.tsx` — Expected: FAIL(「음수 끝」을 보임).
- [ ] **Step 4: 구현.** `userFsmState`: `activities`의 값이 하나라도 있으면 그 상태들을 `userStateName`으로 바꿔 「, 」로 잇고, 아니면 지금처럼 `state`. 타이머 뒤붙임은 그대로. 주석에 까닭(09: 음수 타이머가 끝나도 TV는 켜져 있음).
- [ ] **Step 5: 통과 확인.** Run: `npm --prefix ui test -- tests/dashboard/user-fsm-decision.test.tsx` 와 `npm --prefix ui run typecheck` — Expected: PASS·오류 없음. `npm run lint` — Expected: 통과(화면 글 검사 포함).
- [ ] **Step 6: 커밋.** `git add ui/src/dashboard/user-fsm.ts ui/tests/dashboard/user-fsm-decision.test.tsx && git commit -m "Show every active user activity on the dashboard user state card"` (`ui/package-lock.json`·`ui/node_modules`는 커밋하지 않는다)

---

### Task 8: 문서 한 줄과 전체 확인

**Files:**
- Modify: `docs/keyword-pipeline.md:17-18`

- [ ] **Step 1: 문서.** 4단계 줄의 입력을 `판단 글, 지금 상태들(켜진 활동마다 + 마지막 상태), 사용자 FSM, 목록`, 출력을 `켜진 활동마다 상태 하나(목록) + 트리거 하나(목록 안에서)`로; 5단계 줄의 입력을 `트리거, 활동마다 상태, 가전 트리거`, 출력을 `활동마다 상태 이동(여러 활동을 함께 켬), 로봇 행동, 활동마다 타이머`로.
- [ ] **Step 2: 전체 확인.** Run: `npx vitest run` (루트 시험 전부) — Expected: PASS. `npx tsc --noEmit` — 오류 없음. `npm run lint` — 통과.
- [ ] **Step 3: 고친 있는 시험 목록 확인.** `git diff origin/main --stat -- tests ui/tests`로 Ruling 14 목록(fsm·run·node·replay·pick의 고친 곳)과 새 시험만 바뀌었는지 본다. 다른 시험 파일이 바뀌었으면 그 까닭을 보고에 적는다.
- [ ] **Step 4: 커밋.** `git add docs/keyword-pipeline.md && git commit -m "Note per-activity states in the keyword pipeline table"`

---

## Self-Review 메모

- 명세 1·2(활동 목록, 활동마다 한 칸) → Task 2. 3(도착 활동만 바꿈) → Task 2, 밤 규칙 → Task 1. 4(새 활동 더함, done으로만 끝남) → Task 2. 5(활동마다 타이머·자리 안 보임 멈춤·Start/Stop/Timeout) → Task 2. 6(done 뜻) → Task 5(밤)·Task 4(낮). 7(활동마다 답·두 번 연달아·목록 밖 활동·자기 상태 화살표·Timeout 맞추기 안 함) → Task 3·4, 출발 상태 규칙은 Task 2. 8(안 보이면 아무것도 안 바꿈) → Task 3 마지막 시험. 9(다시 보이면 end 줄) → Task 4 지시문. 10(행동 FIFO) → 고칠 것 없음: `camera()`가 사건을 나온 차례로 `out`에 넣고 `exec.ts`가 그 차례로 낸다. 빈칸(출발 상태) → Task 2. Happened 활동 → Task 2·5·6. 계약 `state` 유지 → Task 6.
- 이름 맞춤: `fromStates`·`activities`·`timerEnds`·`saidStates`·`activityOf`·`said_states`·`timer_ends`는 모든 Task에서 같은 이름이다.
