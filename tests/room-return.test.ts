import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { StationMap } from "../src/contract/stations.js";
import { returnTarget } from "../src/act/robot/dock.js";
import { repoPath } from "../src/shared/paths.js";

const map:StationMap = JSON.parse(readFileSync(repoPath("twin/data/homes/mokryeon_180b/stations.json"),"utf8"));
const dock:[number,number,number]=[2,0,2];
const day={batteryLow:null,userRoom:"living",mealLook:null as string|null};
describe("복귀 목적지",()=>{
  it("사용자가 있는 방의 대기 자리만 고른다(밤이어도)",()=>{
    expect(returnTarget(day,map,dock)).toEqual({kind:"station",id:"living_standby"});
    expect(returnTarget({...day,userRoom:null},map,dock)).toBeNull();
    expect(returnTarget(day,null,dock)).toBeNull();
  });
  it("실제 저전력만 충전 자리가 있을 때 충전 자리로 간다",()=>{
    expect(returnTarget({...day,batteryLow:true},map,dock)).toEqual({kind:"dock",position:dock});
    expect(returnTarget({...day,batteryLow:true},map,null)).toBeNull();
  });
  it("바로 정리로 치운 뒤(mealLook) 5분 동안은 식탁 관찰 자리, 그 밖은 사용자 방 대기 자리. 저전력이 먼저다",()=>{
    expect(returnTarget({...day,mealLook:"meal_watch"},map,dock)).toEqual({kind:"station",id:"meal_watch"});
    expect(returnTarget({...day,mealLook:"없는_자리"},map,dock)).toEqual({kind:"station",id:"living_standby"});
    expect(returnTarget({...day,mealLook:"meal_watch",batteryLow:true},map,dock)).toEqual({kind:"dock",position:dock});
  });
});
