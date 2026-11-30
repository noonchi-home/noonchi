import { expect,it } from "vitest";
import { PicturedViewingPosition } from "../src/goal/tv-evidence.js";
import type { Body } from "../src/bus/index.js";

const source="run-1";
function photo(offset:number, overrides:Partial<Body<"/world/viewing_position">>={}):Body<"/world/viewing_position"> {
  return {device:"tv",stream:"movie-1",anchor_ms:500,offset_ms:offset,observed_ms:1000+offset,reading:"same_position_empty",panel_matched:true,rev:1,...overrides};
}
it("releases only after two seconds of original views of the watched seat and a current registered display",()=>{
  const position=new PicturedViewingPosition();
  expect(position.sample(photo(0),source)).toBeNull();
  position.watching("tv",500,source);
  for (const ms of [0,500,1000,1500,2000]) expect(position.sample(photo(ms,{panel_matched:false}),source)).toBeNull();
  expect(position.sample(photo(2500),source)).toBe(1000);
  expect(position.vacant("tv",source,3600)).toBe(true);
  expect(position.vacant("tv","previous-run",3600)).toBe(false);
  expect(position.vacant("tv",source,4600)).toBe(false);
  position.sample(photo(3000,{reading:"uncertain"}),source);
  expect(position.vacant("tv",source,4000)).toBe(false);
});
it("breaks the vacancy when the camera turns away, a viewer returns, or there is a gap",()=>{
  const position=new PicturedViewingPosition();
  position.watching("tv",500,source);
  for (const ms of [0,500,1000]) position.sample(photo(ms),source);
  expect(position.sample(photo(1500,{reading:"uncertain"}),source)).toBeNull();
  for (const ms of [2000,2500,3000,3500]) expect(position.sample(photo(ms),source)).toBeNull();
  expect(position.sample(photo(4000,{reading:"other_person_present"}),source)).toBeNull();
  for (const ms of [4500,5000,6500,7000,7500,8000]) expect(position.sample(photo(ms),source)).toBeNull();
  expect(position.sample(photo(8500),source)).toBe(7500);
  expect(position.sample(photo(8500),source)).toBeNull();
});
it("does not transfer an occupancy observation to another recording, seat anchor or device",()=>{
  for (const different of [{device:"other"},{anchor_ms:700}]) {
    const position=new PicturedViewingPosition();
    position.watching("tv",500,source);
    for (const ms of [0,500,1000,1500,2000]) expect(position.sample(photo(ms,different),source)).toBeNull();
  }
  const position=new PicturedViewingPosition();
  position.watching("tv",500,source);
  for (const ms of [0,500,1000,1500]) position.sample(photo(ms),source);
  expect(position.sample(photo(2000),"run-2")).toBeNull();
});
