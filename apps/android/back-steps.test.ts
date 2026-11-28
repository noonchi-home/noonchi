import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { backStack } from "./back-steps.ts";

const source = (name: string) => readFileSync(new URL(name, import.meta.url), "utf8").split("\r\n").join("\n");

test("with no open sub-screen the back press is not handled, so Android does its default", () => {
  const stack = backStack();
  assert.equal(stack.handle(), false);
});

test("the back press goes to the latest opened sub-screen only, and after it closes the one before takes the next press", () => {
  const stack = backStack();
  const seen: string[] = [];
  const closeSettings = stack.push(() => seen.push("settings page → list"));
  const closeRemote = stack.push(() => seen.push("learn → remote"));
  assert.equal(stack.handle(), true);
  assert.deepEqual(seen, ["learn → remote"]);
  closeRemote();
  assert.equal(stack.handle(), true);
  assert.deepEqual(seen, ["learn → remote", "settings page → list"]);
  closeSettings();
  assert.equal(stack.handle(), false);
  closeSettings();
  assert.equal(stack.handle(), false);
});

test("the settings pages and the remote screens register their back step, and the remote inner screens go to their parent", () => {
  assert.match(source("ConnectedSettings.tsx"), /useBackStep\(!!page,/);
  assert.match(source("ConnectedRemotes.tsx"), /useBackStep\(!!inner,/);
  assert.match(source("ConnectedUi.tsx"), /BackHandler\.addEventListener\("hardwareBackPress"/);
});
