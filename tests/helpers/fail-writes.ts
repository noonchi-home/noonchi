// 시험: 기록 표에 어떤 줄을 넣으려 하면 던지게 한다(옛 SQLite 트리거 대신). 돌려준 함수를 부르면 되돌린다.
import type { HistoryDb } from "../../src/brain/history/db.js";
import type { Row } from "../../src/store/tables.js";

export function failWrites(db: HistoryDb, when: (table: string, row: Row) => boolean, message = "test write failed"): () => void {
  const t = db.tables as unknown as { put: (table: string, key: string, row: Row) => void };
  const put = t.put.bind(db.tables);
  t.put = (table, key, row) => {
    if (when(table, row)) throw new Error(message);
    put(table, key, row);
  };
  return () => { delete (t as { put?: unknown }).put; };
}
