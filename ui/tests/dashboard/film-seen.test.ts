import { expect, it } from "vitest";
import { filmSeenAt, parseFilmSeen, type FilmSeen } from "../../src/dashboard/film-seen";

const shape = (label: "person" | "cup") => ({label, score:.9, mask:{at:[0,0,10,10] as [number,number,number,number], cols:1, rows:1, bits:"gA=="}});
const film: FilmSeen = {
  version:1, film:"a".repeat(64), stepMs:100, frame:{width:960,height:540},
  frames:[[shape("person")],[],[shape("cup")]],
};

it("gives the shapes detected on the film frame nearest the film time", () => {
  expect(filmSeenAt(film,0)?.shapes.map(s => s.label)).toEqual(["person"]);
  expect(filmSeenAt(film,49)?.shapes.map(s => s.label)).toEqual(["person"]);
  // A frame with nothing detected clears the layer instead of holding the last shapes.
  expect(filmSeenAt(film,50)).toMatchObject({type:"seen",shapes:[],captured_at_ms:100,frame:{width:960,height:540}});
  expect(filmSeenAt(film,210)).toMatchObject({shapes:[{label:"cup"}],captured_at_ms:200});
});

it("has nothing outside the detected frames", () => {
  expect(filmSeenAt(film,-60)).toBeNull();
  expect(filmSeenAt(film,250)).toBeNull();
  expect(filmSeenAt(film,Number.NaN)).toBeNull();
  expect(filmSeenAt(null,0)).toBeNull();
});

it("gives the same event for the same frame, so the layer redraws only when the frame changes", () => {
  expect(filmSeenAt(film,10)).toBe(filmSeenAt(film,40));
  expect(filmSeenAt(film,10)).not.toBe(filmSeenAt(film,60));
});

it("reads only a file made for this film", () => {
  expect(parseFilmSeen(film,film.film)).toBe(film);
  expect(parseFilmSeen(film,"b".repeat(64))).toBeNull();
  expect(parseFilmSeen({...film,stepMs:0},film.film)).toBeNull();
  expect(parseFilmSeen({ok:false},film.film)).toBeNull();
});
