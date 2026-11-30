import { afterEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import type { ManualEntry, ManualSnapshot } from "../../../src/contract/manual-learning.ts";
import { ManualReflectionRecord } from "../../src/dashboard/ManualReflectionRecord";

const initial = {
  session:"resident", home:"home", seq:1, versions:{fsm:0,policy:0},
  fsm:{states:[],edges:[]}, catalog:{states:[],signals:[],actions:[]},
  policy:{context:"cup_left_on_table",compare:["contents","next_activity"],priority:[],reconsiderOn:[]},
  runtime:{current:null,timer:null,cup:null,tv:null,decision:null}, entries:[],
} satisfies ManualSnapshot;
const observation: ManualEntry = {seq:1,atMs:1000,versions:initial.versions,runtime:initial.runtime,
  observation:{atMs:1000,scene:"거실",actor:"resident",signal:"tv_off",target:"tv",evidence:{medium:"external",ref:"TV",offsetMs:1000}}};
const reflected:ManualEntry = {seq:2,atMs:2000,versions:{fsm:1,policy:0},runtime:initial.runtime,
  reflection:{before:initial.versions,after:{fsm:1,policy:0},reason:["사용자가 TV를 끔"],
    evidence:[JSON.stringify(["TV",1000,"tv","tv_off"])],comparisons:[],independentValidation:false,evaluation:"offline_replay",
    executionEntries:[],reviewedEvidence:[]}};
const before={...initial,entries:[observation]};
const after={...initial,seq:2,versions:reflected.versions,entries:[observation,reflected],fsm:{states:["watching","watch_ended"],edges:[]}} satisfies ManualSnapshot;

afterEach(()=>vi.unstubAllGlobals());

it("opens the cited observation and directly compares the two persisted versions with only GET requests", async()=>{
  const fetch=vi.fn(async(url:string)=>Response.json(url.endsWith("=1") ? before : after));
  vi.stubGlobal("fetch",fetch);
  render(<ManualReflectionRecord seq="2" />);
  expect(await screen.findByRole("button",{name:"0:01.0 · TV 꺼짐"})).toHaveAttribute("aria-pressed","true");
  fireEvent.click(screen.getByRole("button",{name:"FSM 변경"}));
  expect(screen.getByText("사용자가 TV를 끔")).toBeVisible();
  expect(screen.getByText("변경 전 · V0")).toBeVisible();
  expect(screen.getByText("변경 후 · V1")).toBeVisible();
  expect(fetch.mock.calls).toEqual([["/api/manual-learning?seq=2",undefined],["/api/manual-learning?seq=1",undefined]]);
});

it("does not display a different reflection when the server resolves an unavailable sequence to its latest entry", async()=>{
  vi.stubGlobal("fetch",vi.fn(async()=>Response.json(after)));
  render(<ManualReflectionRecord seq="7" />);
  expect(await screen.findByRole("alert")).toBeVisible();
  expect(screen.queryByText("저장된 자기반성 기록")).toBeNull();
});
