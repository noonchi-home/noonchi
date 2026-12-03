// 사용자 FSM이 타이머를 켤 때 폰 명령 줄에 내는 대기 알림(src/brain/userfsm/exec.ts WAIT_TEXT, 실행 추적 notice 자리)의 명령 id · 단계 id:
// 명령 id wait:<번호>, 단계 id wait:<번호>:1. 답 단추가 없어 영상 판정(scripts/video-check.ts)은 누르지 않는다.
export const waitId = (id: string): string => `wait:${id}`;
export const isWaitStep = (step: string): boolean => step.startsWith("wait:");
