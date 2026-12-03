// browser.ts — World State 도메인의 브라우저 입구: node 모듈 없이 읽히는 것만 둔다(화면·화면 시험이 닿는 길).
// 집 상태 노드(src/world/node.ts)는 통로(node:crypto)를 쓰므로 index.ts로만 나간다.
export { WORLD_TEXT_MAX } from "./text.js";
export { personKeywords, type PersonKeywords } from "./keywords.js";
