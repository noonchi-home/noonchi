import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const kt = readFileSync(new URL("modules/noonchi-twa/android/src/main/java/app/noonchi/twa/NoonchiTwaModule.kt", import.meta.url), "utf8").split("\r\n").join("\n");

test("when Chrome cannot verify the app and AR server link, the same camera URL opens in a Chrome Custom Tab and the call resolves", () => {
  assert.doesNotMatch(kt, /finish\(this@Attempt, LINK_FAILED\)/);
  assert.match(kt, /import androidx\.browser\.customtabs\.CustomTabsIntent/);
  assert.match(kt, /CustomTabsIntent\.Builder/);
  assert.match(kt, /\.setPackage\(CHROME\)/);
  assert.match(kt, /\.launchUrl\(activity, cameraUrl\(attempt\.url\)\)/);
  // 확인 결과가 거짓이거나 세션이 없을 때, 확인 요청을 못 보낼 때, Chrome 준비가 안 될 때, 확인을 기다리다 시간이 지날 때
  assert.equal(kt.match(/openTab\(this@Attempt/g)?.length, 3);
  assert.match(kt, /val timeout = Runnable \{ openTab\(this, session = null\) \}/);
});

test("when the link is verified the camera still opens as a Trusted Web Activity in landscape", () => {
  assert.match(kt, /TrustedWebActivityIntentBuilder\(cameraUrl\(url\)\)[\s\S]*?\.setScreenOrientation\(ScreenOrientation\.LANDSCAPE\)[\s\S]*?\.launchTrustedWebActivity\(activity\)/);
});
