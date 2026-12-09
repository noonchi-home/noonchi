// 메모리 표: 트랜잭션 · SAVEPOINT 되돌리기, 커밋 때 바뀐 줄 한 번, 붙잡기(capture)와 다시 적용(apply), 읽기 전용 보기.
import { describe, expect, it } from "vitest";
import { Tables, type Change } from "../src/store/tables.js";

const make = () => new Tables(["a", "b"]);

describe("Tables", () => {
  it("트랜잭션 밖에서 쓰면 던진다", () => {
    expect(() => make().put("a", "1", { v: 1 })).toThrow(/트랜잭션/);
  });

  it("안쪽 tx가 던지면 안쪽에서 바꾼 것만 되돌리고, 커밋 때 바뀐 줄을 한 번 준다(같은 열쇠는 마지막 값)", () => {
    const t = make();
    const commits: Change[][] = [];
    t.onCommit = (c) => commits.push(c);
    t.tx(() => {
      t.put("a", "1", { v: 1 });
      t.put("a", "1", { v: 2 });
      expect(() => t.tx(() => { t.put("b", "x", { v: 9 }); t.del("a", "1"); throw new Error("x"); })).toThrow("x");
      expect(t.get("a", "1")).toEqual({ v: 2 });
      expect(t.get("b", "x")).toBeUndefined();
    });
    expect(commits).toEqual([[{ table: "a", key: "1", row: { v: 2 } }]]);
  });

  it("바깥 tx가 던지면 모두 되돌리고 onCommit을 부르지 않는다", () => {
    const t = make();
    let n = 0;
    t.onCommit = () => { n++; };
    t.tx(() => t.put("a", "1", { v: 1 }));
    expect(() => t.tx(() => { t.put("a", "1", { v: 5 }); t.put("a", "2", { v: 2 }); throw new Error("no"); })).toThrow("no");
    expect([...t.rows("a")]).toEqual([{ v: 1 }]);
    expect(n).toBe(1);
  });

  it("바뀌지 않은 줄은 바뀜에 넣지 않는다(넣었다 지운 새 줄)", () => {
    const t = make();
    const commits: Change[][] = [];
    t.onCommit = (c) => commits.push(c);
    t.tx(() => { t.put("a", "1", { v: 1 }); t.del("a", "1"); });
    expect(commits).toEqual([[]]);
  });

  it("capture는 쓴 것을 바뀜으로 돌려주고 표는 그대로 두며, apply가 다시 적용한다(onCommit 없음)", () => {
    const t = make();
    t.tx(() => t.put("a", "1", { v: 1 }));
    let n = 0;
    t.onCommit = () => { n++; };
    const { value, changes } = t.capture(() => { t.put("a", "1", { v: 2 }); t.put("b", "x", { v: 3 }); return 7; });
    expect(value).toBe(7);
    expect(t.get("a", "1")).toEqual({ v: 1 });
    expect(t.get("b", "x")).toBeUndefined();
    t.apply(changes);
    expect(t.get("a", "1")).toEqual({ v: 2 });
    expect(t.get("b", "x")).toEqual({ v: 3 });
    expect(n).toBe(0);
  });

  it("넣은 줄은 복사본이라 밖에서 고쳐도 표가 바뀌지 않는다", () => {
    const t = make();
    const row = { v: 1 };
    t.tx(() => t.put("a", "1", row));
    row.v = 99;
    expect(t.get("a", "1")).toEqual({ v: 1 });
  });

  it("줄 감시: 넣기 · 바꾸기 · 지우기 · 되돌리기마다 앞뒤 줄을 준다", () => {
    const t = make();
    const seen: unknown[] = [];
    t.watch("a", (key, before, after) => seen.push([key, before?.v ?? null, after?.v ?? null]));
    t.tx(() => t.put("a", "1", { v: 1 }));
    expect(() => t.tx(() => { t.put("a", "1", { v: 2 }); throw new Error("x"); })).toThrow();
    expect(seen).toEqual([["1", null, 1], ["1", 1, 2], ["1", 2, 1]]);
  });

  it("읽기 전용 보기는 같은 줄을 읽고, 쓰면 readonly 오류", () => {
    const t = make();
    const ro = t.readOnlyView();
    t.tx(() => t.put("a", "1", { v: 1 }));
    expect(ro.get("a", "1")).toEqual({ v: 1 });
    expect(() => ro.tx(() => ro.put("a", "2", {}))).toThrow(/readonly/i);
  });

  it("없는 표 이름은 던진다", () => {
    expect(() => make().get("zz", "1")).toThrow(/zz/);
  });
});
