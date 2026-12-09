// 그래프 저장소: 기록 DB · 수동 학습 저장소의 줄을 Neo4j 노드로 저장한다.
// 줄 하나 = (:<라벨> {scope, key, body, ...글·수 속성}) 노드 하나. body는 줄 전체 JSON(불러올 때 이것만 읽는다: Neo4j 정수가 Integer로 오는 것을 피한다).
// 글·수 속성은 Neo4j에서 바로 찾아보라고 함께 둔다. scope는 런타임 하나(한 Neo4j에 여러 런타임이 함께 산다).
// 시험은 MemoryGraph(같은 약속의 메모리 가짜)를 쓰고, 실제 Neo4j 시험은 NEO4J_URL이 있을 때만 돈다(tests/store-graph-neo4j.test.ts).
import neo4j, { type Driver } from "neo4j-driver";

export interface GraphConfig { url: string; user: string; password: string; database: string }

/** NEO4J_URL(기본 bolt://127.0.0.1:7687) · NEO4J_USER(neo4j) · NEO4J_PASSWORD · NEO4J_DATABASE(neo4j). bolt · neo4j 주소가 아니면 시작을 막는다. */
export function graphConfig(env: Record<string, string | undefined>): GraphConfig {
  const url = env.NEO4J_URL?.trim() || "bolt://127.0.0.1:7687";
  if (!/^(bolt|neo4j)(\+s|\+ssc)?:\/\//.test(url)) throw new Error(`NEO4J_URL=${url}: bolt:// 또는 neo4j:// 주소여야 합니다`);
  return { url, user: env.NEO4J_USER?.trim() || "neo4j", password: env.NEO4J_PASSWORD ?? "", database: env.NEO4J_DATABASE?.trim() || "neo4j" };
}

/** 줄 하나의 바뀜: props가 null이면 지운다. */
export interface NodeChange { label: string; key: string; props: Record<string, unknown> | null }
export interface StoredNode { key: string; props: Record<string, unknown> }

export interface GraphStore {
  /** 바뀜을 트랜잭션 하나로 저장한다. 하나라도 실패하면 아무것도 남지 않고 던진다. 같은 열쇠가 여러 번 오면 마지막 것만 남는다. */
  save(scope: string, changes: readonly NodeChange[]): Promise<void>;
  /** 그 scope · 라벨의 줄 전부(차례 없음). */
  load(scope: string, label: string): Promise<StoredNode[]>;
  /** 그 scope의 줄을 모두 지운다(demo-setup --fresh 등). */
  clear(scope: string): Promise<void>;
  ping(): Promise<boolean>;
  close(): Promise<void>;
}

const LABEL = /^[A-Z][A-Za-z0-9]*$/;
function checkLabel(label: string): string {
  if (!LABEL.test(label)) throw new Error(`그래프 라벨 ${label}: 영문 대문자로 시작하는 이름이어야 합니다`);
  return label;
}

/** 같은 (라벨, 열쇠)는 마지막 바뀜만 남긴다. */
function last(changes: readonly NodeChange[]): NodeChange[] {
  const m = new Map<string, NodeChange>();
  for (const c of changes) { checkLabel(c.label); m.set(`${c.label}\u0000${c.key}`, c); }
  return [...m.values()];
}

/** Neo4j에 둘 속성: body(전체 JSON)와 글 · 수 · 참거짓인 열. */
function nodeProps(scope: string, key: string, props: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(props)) {
    if (k === "scope" || k === "key" || k === "body") continue;
    if (typeof v === "string" || typeof v === "boolean") out[k] = v;
    else if (typeof v === "number" && Number.isFinite(v)) out[k] = Number.isInteger(v) ? neo4j.int(v) : v;
  }
  return { ...out, scope, key, body: JSON.stringify(props) };
}

export class Neo4jGraph implements GraphStore {
  #labels = new Set<string>();
  private constructor(private readonly driver: Driver, private readonly database: string) {}

  /** 연결하고 한 번 물어본다(안 되면 던진다). */
  static async connect(c: GraphConfig): Promise<Neo4jGraph> {
    const driver = neo4j.driver(c.url, neo4j.auth.basic(c.user, c.password), { disableLosslessIntegers: false });
    try {
      await driver.verifyConnectivity({ database: c.database });
    } catch (e) {
      await driver.close();
      throw new Error(`Neo4j ${c.url}에 연결하지 못했어요: ${e instanceof Error ? e.message : String(e)}`);
    }
    return new Neo4jGraph(driver, c.database);
  }

  /** 라벨마다 (scope, key) 유일 제약을 처음 쓸 때 만든다(스키마 바꿈은 쓰기 트랜잭션과 따로 돈다). */
  async #ensure(labels: Iterable<string>): Promise<void> {
    for (const label of labels) {
      if (this.#labels.has(label)) continue;
      await this.driver.executeQuery(
        `CREATE CONSTRAINT ${label.toLowerCase()}_scope_key IF NOT EXISTS FOR (n:${checkLabel(label)}) REQUIRE (n.scope, n.key) IS UNIQUE`,
        {}, { database: this.database });
      this.#labels.add(label);
    }
  }

  async save(scope: string, changes: readonly NodeChange[]): Promise<void> {
    const list = last(changes);
    if (!list.length) return;
    const byLabel = new Map<string, { put: Record<string, unknown>[]; del: string[] }>();
    for (const c of list) {
      const g = byLabel.get(c.label) ?? { put: [], del: [] };
      if (c.props) g.put.push({ key: c.key, props: nodeProps(scope, c.key, c.props) });
      else g.del.push(c.key);
      byLabel.set(c.label, g);
    }
    await this.#ensure(byLabel.keys());
    const session = this.driver.session({ database: this.database });
    try {
      await session.executeWrite(async (tx) => {
        for (const [label, g] of byLabel) {
          if (g.del.length) await tx.run(`UNWIND $keys AS k MATCH (n:${label} {scope: $scope, key: k}) DETACH DELETE n`, { scope, keys: g.del });
          if (g.put.length) await tx.run(`UNWIND $rows AS r MERGE (n:${label} {scope: $scope, key: r.key}) SET n = r.props`, { scope, rows: g.put });
        }
      });
    } finally {
      await session.close();
    }
  }

  async load(scope: string, label: string): Promise<StoredNode[]> {
    const r = await this.driver.executeQuery(`MATCH (n:${checkLabel(label)} {scope: $scope}) RETURN n.key AS key, n.body AS body`, { scope }, { database: this.database });
    return r.records.map((rec) => ({ key: String(rec.get("key")), props: JSON.parse(String(rec.get("body"))) as Record<string, unknown> }));
  }

  async clear(scope: string): Promise<void> {
    await this.driver.executeQuery("MATCH (n {scope: $scope}) CALL { WITH n DETACH DELETE n } IN TRANSACTIONS OF 5000 ROWS", { scope }, { database: this.database });
  }

  async ping(): Promise<boolean> {
    try { await this.driver.executeQuery("RETURN 1", {}, { database: this.database }); return true; } catch { return false; }
  }

  async close(): Promise<void> {
    await this.driver.close();
  }
}

/** 시험용 가짜: 같은 약속을 메모리에서 지킨다. fail(n)은 다음 n번 저장을 실패시키고, gate()는 열릴 때까지 저장을 붙잡는다. */
export class MemoryGraph implements GraphStore {
  readonly #nodes = new Map<string, Map<string, Map<string, Record<string, unknown>>>>();
  #fail = 0;
  #gate: Promise<void> | null = null;
  /** 저장이 끝난 수(시험이 커밋 수를 본다). */
  saves = 0;

  fail(n = 1): void { this.#fail += n; }

  gate(): { open(): void } {
    let open!: () => void;
    this.#gate = new Promise<void>((r) => { open = r; });
    const gate = this.#gate;
    return { open: () => { if (this.#gate === gate) this.#gate = null; open(); } };
  }

  async save(scope: string, changes: readonly NodeChange[]): Promise<void> {
    const list = last(changes);
    if (this.#gate) await this.#gate;
    if (this.#fail > 0) { this.#fail--; throw new Error("그래프 저장 실패(시험)"); }
    const labels = this.#nodes.get(scope) ?? new Map<string, Map<string, Record<string, unknown>>>();
    this.#nodes.set(scope, labels);
    for (const c of list) {
      const rows = labels.get(c.label) ?? new Map<string, Record<string, unknown>>();
      labels.set(c.label, rows);
      if (c.props) rows.set(c.key, JSON.parse(JSON.stringify(c.props)) as Record<string, unknown>);
      else rows.delete(c.key);
    }
    this.saves++;
  }

  async load(scope: string, label: string): Promise<StoredNode[]> {
    const rows = this.#nodes.get(scope)?.get(checkLabel(label));
    return rows ? [...rows].map(([key, props]) => ({ key, props: JSON.parse(JSON.stringify(props)) as Record<string, unknown> })) : [];
  }

  async clear(scope: string): Promise<void> { this.#nodes.delete(scope); }
  async ping(): Promise<boolean> { return true; }
  async close(): Promise<void> { /* 없음 */ }
}
