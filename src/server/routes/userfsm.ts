import { HttpError, type RouteKit } from "./kit.js";

/** 사용자 FSM: 지금 판본·상태와 밤 자기반성(src/server/home/userfsm.ts). */
export function userFsmRoutes({ opts, route }: RouteKit): void {
  const fsm = () => {
    if (!opts.userFsm) throw new HttpError(404, "사용자 FSM이 없어요.");
    return opts.userFsm;
  };
  route("GET", /^\/api\/userfsm$/, async () => fsm().now());
  route("POST", /^\/api\/userfsm\/night$/, async () => fsm().night());
}
