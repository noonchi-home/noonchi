# 기록 저장소를 SQLite에서 Neo4j로 옮기기 — 구현 계획

**목표:** 저장소 코드에서 SQLite를 없앤다. 기록 DB · 수동 학습 저장소 · 사용자 FSM 판본은 Neo4j에 저장하고, 녹화 파일은 JSONL, 서버 잠금은 잠금 파일로 바꾼다.

**구조:** 서버가 시작할 때 Neo4j에서 그 런타임의 기록을 메모리 표로 불러온다. 읽기는 메모리 표에서 동기로 한다(부르는 코드 그대로). 쓰기는 메모리 표에서 트랜잭션으로 바뀐 줄을 모은 뒤 Neo4j 트랜잭션으로 커밋하고, 커밋이 끝나야 메모리에 반영하고 확인(ack)한다.

**기술:** neo4j-driver 6.x, Neo4j 5 Community(Docker), Node 22, vitest.

## 정한 것(사용자 답)

- SQLite 전부 제거. 녹화 파일(bag)은 JSONL, 서버 잠금은 잠금 파일.
- 서버는 Docker Compose의 neo4j 서비스를 쓴다. 단위 시험은 메모리 속 가짜 저장소(MemoryGraph), Neo4j 연결 시험은 `NEO4J_URL`이 있을 때만 도는 몇 개.
- 구조는 「메모리 + Neo4j 저장」.
- matter.js 자체 저장소(`MATTER_STORAGE_DRIVER=sqlite`)는 라이브러리 내부라 그대로 둔다.
- 예전 SQLite 기록을 Neo4j로 한 번 옮기는 스크립트 하나만 남긴다(`scripts/import-sqlite-history.ts`). 서버 코드에는 SQLite가 없다. Python 가져오기 도구(`scripts/history-graph/`)는 이것으로 대신하고 지운다.

## 전역 조건

- `node:sqlite`는 `scripts/import-sqlite-history.ts`에서만 쓴다. lint 검사가 다른 파일의 `node:sqlite`를 막는다.
- Neo4j 설정: `NEO4J_URL`(기본 `bolt://127.0.0.1:7687`), `NEO4J_USER`(기본 `neo4j`), `NEO4J_PASSWORD`, `NEO4J_DATABASE`(기본 `neo4j`).
- 한 Neo4j에 여러 런타임이 함께 산다: 모든 노드에 `scope` 속성(런타임 폴더 실제 경로 + 학습 세션 해시)을 둔다.
- 쓰기 확인은 Neo4j 커밋 뒤. Neo4j가 실패하면 메모리에도 남지 않고 Promise가 실패한다(버스가 다시 준다).
- 메모리: Neo4j 컨테이너 힙 512MB(`NEO4J_server_memory_heap_max__size=512m`, 페이지 캐시 256MB).
- 시험은 `--maxWorkers=2`, 파일 30개씩.
- 글은 쉬운 한국어, 색은 토큰, 화면 글자는 `words.ts`(기존 lint).

---

## 파일 구조

| 파일 | 맡는 일 |
|---|---|
| `src/store/graph.ts` (새) | `GraphStore` 인터페이스, `Neo4jGraph`(neo4j-driver), `MemoryGraph`(시험용 가짜), 설정 읽기 `graphConfig(env)` |
| `src/store/tables.ts` (새) | 메모리 표 `Tables`: 표마다 열쇠 → 줄, 트랜잭션 · SAVEPOINT, 바뀐 줄 모음(`ChangeSet`), 되돌리기 |
| `src/store/persist.ts` (새) | `TableSpec`(표 → Neo4j 라벨 · 열쇠 속성), `loadTables(store, scope, specs)`, `saveChanges(store, scope, specs, changes)` |
| `src/brain/history/db.ts` | `HistoryDb`를 `Tables` 위로. 같은 공개 함수. `HistoryDb.load(store, scope, tz)`, `readOnly()` 보기 |
| `src/brain/history/cup-answer.ts` | `Tables` 위로 |
| `src/server/home/node-deliveries.ts` | 원시 SQL 두 곳을 `HistoryDb.householdRows(...)`로 |
| `src/record/graph-writer.ts` (새) | `GraphWriter`: 쓰기 묶음을 차례로 메모리 적용 → 바뀐 줄 모음 → 되돌림 → Neo4j 커밋 → 다시 적용 → 확인 |
| `src/record/thread-writer.ts` · `writer-thread.ts` · `writer-worker.mjs` | 지운다 |
| `src/record/writer.ts` | `writeBatch`의 `total_changes()`를 `ChangeSet` 크기로 |
| `src/brain/manual/store.ts` | `ManualLearning` · `UserFsmVersions`를 `Tables` 위로, 쓰기 뒤 순서대로 Neo4j 저장(`flush()`·`close()`가 기다림) |
| `src/record/bag.ts` | JSONL 파일 + 메모리 색인 |
| `src/server/lock.ts` | 잠금 파일(`server.lock`, pid · 시각), 죽은 pid면 가져감. `acquireFileLock(path)` 내보냄 |
| `src/server/start.ts` · `src/server/home/index.ts` · `src/server/home/userfsm.ts` | 새 저장소 연결 |
| `scripts/*` | 아래 작업 8 |
| `deploy/compose.yaml` · `deploy/compose.dev.yaml` · `.env.example` | neo4j 서비스 · 설정 |
| `scripts/lint-*.ts` (기존 lint 묶음) | `node:sqlite` 막기 |

---

### 작업 1: Neo4j 연결과 가짜 저장소

**파일:** 새 `src/store/graph.ts`, `tests/store-graph.test.ts`, `tests/store-graph-neo4j.test.ts`; 고침 `package.json`(neo4j-driver), `deploy/compose.yaml`, `deploy/compose.dev.yaml`, `.env.example`

**만드는 것:**
```ts
export interface GraphConfig { url: string; user: string; password: string; database: string }
export function graphConfig(env: Record<string, string | undefined>): GraphConfig;
/** 한 트랜잭션: 문장을 차례로 돌린다. 하나라도 실패하면 모두 되돌리고 던진다. */
export interface GraphStore {
  write(statements: readonly { cypher: string; params: Record<string, unknown> }[]): Promise<void>;
  read<T = Record<string, unknown>>(cypher: string, params: Record<string, unknown>): Promise<T[]>;
  ping(): Promise<boolean>;
  close(): Promise<void>;
}
export class Neo4jGraph implements GraphStore { static connect(c: GraphConfig): Promise<Neo4jGraph> }
/** 시험용: 라벨 · scope · key로 줄을 Map에 둔다. saveChanges/loadTables가 쓰는 문장 모양만 안다. fail()로 다음 write를 실패시킨다. */
export class MemoryGraph implements GraphStore { fail(n?: number): void; gate(): { open(): void } }
```

- [ ] 실패 시험: `graphConfig`가 기본값 · 잘못된 URL(던짐)을 다룬다. `MemoryGraph.write`가 `fail()` 뒤 던지고 아무것도 남기지 않는다.
- [ ] `npx vitest run --maxWorkers=2 tests/store-graph.test.ts` → 실패 확인
- [ ] 구현, 통과 확인
- [ ] Neo4j 시험(`NEO4J_URL` 없으면 건너뜀): `write` 두 문장 중 둘째가 실패하면 첫째도 남지 않는다.
- [ ] compose: `neo4j:5-community` 서비스, 포트 `127.0.0.1:7687`, 힙 512m, 볼륨 `neo4j-data`, healthcheck(`cypher-shell RETURN 1`). `noonchi` 서비스가 그 health를 기다리고 `NEO4J_*`를 받는다. dev compose에도 같은 서비스.
- [ ] 커밋

### 작업 2: 메모리 표

**파일:** 새 `src/store/tables.ts`, `tests/store-tables.test.ts`

**만드는 것:**
```ts
export type Row = Record<string, unknown>;
export interface Change { table: string; key: string; row: Row | null }
export class Tables {
  constructor(names: readonly string[]);
  get(table: string, key: string): Row | undefined;
  rows(table: string): IterableIterator<Row>;       // 넣은 차례
  put(table: string, key: string, row: Row): void;  // 트랜잭션 밖이면 던진다
  del(table: string, key: string): boolean;
  /** 바깥이면 트랜잭션, 안이면 SAVEPOINT. fn이 던지면 그 안에서 바꾼 것만 되돌린다. 바깥 트랜잭션이 끝나면 onCommit(changes)를 부른다. */
  tx<T>(fn: () => T): T;
  onCommit: ((changes: Change[]) => void) | null;
  /** 바뀐 줄 모음을 되돌린다 · 다시 적용한다(GraphWriter가 쓴다). */
  undo(changes: readonly Change[], before: readonly Change[]): void;
  apply(changes: readonly Change[]): void;
  readOnly: boolean;                                // true면 put/del이 "readonly" 오류
}
```
- 넣은 차례는 표마다 증가하는 `seq`로 둔다(SQLite `id` · `ORDER BY at_ms, id`를 대신).
- [ ] 실패 시험: 안쪽 tx가 던지면 안쪽 것만 되돌림 · 바깥은 남음 · onCommit은 바깥 끝에 한 번 · 같은 열쇠 여러 번 바꾸면 마지막 줄 하나 · readOnly면 던짐
- [ ] 구현, 통과, 커밋

### 작업 3: 표 ↔ Neo4j

**파일:** 새 `src/store/persist.ts`, `tests/store-persist.test.ts`

```ts
export interface TableSpec { table: string; label: string; key: (row: Row) => string }
export function loadTables(store: GraphStore, scope: string, specs: readonly TableSpec[], into: Tables): Promise<void>;
export function saveChanges(store: GraphStore, scope: string, specs: readonly TableSpec[], changes: readonly Change[]): Promise<void>;
```
- 줄은 노드 하나: `(:<label> {scope, key, seq, ...열})`. 객체 · 배열 열은 JSON 글로 둔다(`data`, `memory` 등). `MERGE (n:<label> {scope:$scope, key:$key}) SET n = $props`, 지우기는 `MATCH … DETACH DELETE`.
- 기록 줄(`Event`)은 `(:Event)-[:ON_DAY]->(:Day {scope, day})`로 잇는다.
- 제약: 라벨마다 `(scope, key)` 유일 제약을 처음 연결 때 만든다(`CREATE CONSTRAINT IF NOT EXISTS`).
- [ ] 실패 시험(MemoryGraph): 저장한 바뀜을 새 `Tables`로 불러오면 같은 줄 · 같은 차례 · JSON 열 복원. 지운 줄은 불러오지 않는다.
- [ ] 구현, 통과, Neo4j 시험 한 개(같은 왕복), 커밋

### 작업 4: HistoryDb를 메모리 표 위로

**파일:** `src/brain/history/db.ts`, `src/brain/history/cup-answer.ts`, `src/server/home/node-deliveries.ts`; 시험 `tests/history-db.test.ts`, `tests/history-days.test.ts`, `tests/assistance-*.test.ts`, `tests/seed-history.test.ts`

- 표 이름은 지금 SQLite 표 그대로(events, memories, photos, meta, bus_seen, device_last, assistance_seen, beer_rules, assistance_nights, intervention_preferences, intervention_policy, cup_answers, day_skips).
- 공개 함수와 돌려주는 값은 그대로. SQL을 JS로: `list`는 at_ms · seq 차례 거르기, `json_extract`는 `data?.event` 등.
- `HistoryDb.memory(tz)`: 저장 없는 것(시험 · `:memory:` 자리). `HistoryDb.load(store, scope, tz)`: Neo4j에서 불러옴. `readOnly()`: 같은 표를 쓰는 읽기 전용 보기.
- `db.db`(원시 연결) 속성은 없앤다. `node-deliveries.ts`의 두 질의는 `HistoryDb.householdRows({ session, home, event, afterId, untilMs, maxSeq, limit })`로.
- 시험 안의 원시 SQL 17곳은 공개 함수나 `tables` 보기로 바꾼다.
- [ ] 기존 시험에서 원시 SQL을 걷어낸 뒤 실패 확인 → 구현 → 통과
- [ ] `householdRows` 새 시험(현재 SQL과 같은 거르기)
- [ ] 커밋

### 작업 5: 쓰기 — GraphWriter

**파일:** 새 `src/record/graph-writer.ts`; 지움 `thread-writer.ts` · `writer-thread.ts` · `writer-worker.mjs`; 고침 `src/record/writer.ts`, `src/server/start.ts`; 시험 `tests/history-writer.test.ts`, `tests/history-writer-server.test.ts`, `tests/history-writer-load.test.ts`

```ts
export class GraphWriter {
  static open(o: { db: HistoryDb; store: GraphStore; scope: string; maxBatch?: number; log?: (l: string) => void }): GraphWriter;
  api(): HistoryWriter;   // 지금 ThreadWriter.api()와 같은 모양
}
```
- 한 차례(setImmediate)에 부른 쓰기를 묶어(최대 64) 차례로 처리: `writeBatch`로 메모리에 적용 → 바뀐 줄 모음 → 되돌림 → `saveChanges` → 성공이면 다시 적용 후 각 Promise 풀기, 실패면 모두 실패.
- 묶음은 하나씩(앞 묶음이 Neo4j에 커밋돼야 다음 묶음).
- Neo4j가 연속 3번 실패하면 `writable()` false, 한 번 성공하면 수를 지운다(지금 규칙과 같음).
- `start.ts`: 잠금 → `graphConfig` → `Neo4jGraph.connect` → `HistoryDb.load` → `GraphWriter.open`. `history`는 `db.readOnly()`.
- 시험 바뀜: 「커밋 전에는 줄도 ack도 없다」는 `MemoryGraph.gate()`로 Neo4j 커밋을 멈춰 확인. 「작업 스레드가 죽으면」 시험은 「Neo4j가 실패하면」으로.
- [ ] 실패 시험 → 구현 → 통과 → 커밋

### 작업 6: 수동 학습 · 사용자 FSM 판본

**파일:** `src/brain/manual/store.ts`, `src/server/home/index.ts`, `src/server/home/userfsm.ts`; 시험 `tests/manual-learning.test.ts` 등

- `ManualLearning.load(store, scope, session, home)`, `UserFsmVersions.load(store, scope, home)`. 표: manual_entries, manual_versions, manual_click_aliases, manual_dispatches, userfsm_records, userfsm_versions.
- 함수는 동기 그대로. 트랜잭션이 끝날 때 바뀐 줄을 차례 큐에 넣어 Neo4j로 보낸다. `flush()`는 큐가 빌 때까지, `close()`는 flush 뒤 닫음. 저장 실패는 로그에 남기고 `healthy()`가 false.
- 시험은 MemoryGraph로: 다시 불러오면 같은 판본 · 같은 차례.
- [ ] 실패 시험 → 구현 → 통과 → 커밋

### 작업 7: 녹화 파일과 서버 잠금

**파일:** `src/record/bag.ts`, `src/record/replay.ts`, `src/server/lock.ts`; 시험 `tests/record-bag.test.ts`, `tests/server-lock.test.ts`

- Bag: `Bag.open(path | ":memory:")`. 파일이면 줄마다 JSON(`{arrival, arrival_ms, stamp, topic, msg, raw}`)을 덧붙이고, 열 때 읽어 색인을 만든다. `(topic, msg)`가 이미 있으면 쓰지 않는다. 사진 필드는 지금처럼 뺀다. 파일 확장자 `.jsonl`.
- 잠금: `RUNTIME_DIR/server.lock`을 `wx`로 만들고 `{pid, host, at}`를 쓴다. 이미 있으면 그 pid가 살아 있는지(`process.kill(pid, 0)`, 같은 호스트) 보고, 죽었으면 가져간다. 경로는 `realpathSync.native`로 맞춘다(정션 · 대소문자). `release()`는 자기 pid일 때만 지운다.
- 잠금 시험 바뀜: SQLite SHARED 자식 시험 → 「죽은 pid가 남긴 잠금 파일은 가져간다」 시험. SIGKILL 시험은 그대로 통과해야 한다.
- [ ] 실패 시험 → 구현 → 통과 → 커밋

### 작업 8: 스크립트

- `demo-setup.ts` · `seed-history.ts` · `video-check.ts`: `HistoryDb.load`/`GraphWriter`로. `--fresh`는 그 scope의 노드를 지운다(`DETACH DELETE … WHERE n.scope=$scope`).
- `footage-batches.ts` · `footage-sequence.ts` · `footage-tv-sequence.ts`: 쓰기 잠금은 `acquireFileLock`, `footage.sqlite`는 `footage.jsonl`.
- `footage-fsm.ts`: 준비 저장소를 메모리 `ManualLearning`으로 만들고, 적용은 같은 scope의 `ManualLearning.load`에 넣는다.
- `offline-bypass-input.ts` · `record-learned-take.ts`: 예전 `noonchi.db` 대신 `--scope`로 Neo4j에서 읽는다.
- `export-take-replay.ts`: `server.lock` 거르기.
- 새 `scripts/import-sqlite-history.ts`: `noonchi.db` · `manual-learning.db` · `userfsm.db`를 읽어 `saveChanges`로 넣는다(한 번 옮기기). 같은 scope에 이미 줄이 있으면 멈춘다(`--replace`로 덮기).
- `scripts/history-graph/` 지움.
- [ ] 스크립트 시험(`tests/demo-setup.test.ts` 등) 통과 → 커밋

### 작업 9: 막는 장치와 문서

- lint: `node:sqlite`를 `scripts/import-sqlite-history.ts` 밖에서 쓰면 실패(오류 글에 「기록은 src/store/graph.ts · HistoryDb.load」). 예전 코드(이 계획 전 커밋)에서 실패하는지 확인.
- README · `docs/reference.md` · `docs/architecture/*.md` · `.env.example`: SQLite 기록 → Neo4j, `NEO4J_*` 설정, 실행 순서(`docker compose -f deploy/compose.dev.yaml up -d neo4j`).
- [ ] 커밋

### 작업 10: 검증

- [ ] `npx tsc --noEmit -p .`, `ui` tsc, lint
- [ ] 서버 시험 전체(30개씩), ui 시험 전체
- [ ] Neo4j 띄우고 `NEO4J_URL`을 준 Neo4j 시험
- [ ] 서버를 켜 `/api/health`(db: true), 기록 몇 줄 쓰고 껐다 켜서 그대로 읽히는지
- [ ] 결과 보고
