// scripts/verify-idle.mjs — 「idle 生動效果」獨立 Playwright 驗證(專屬 port 5422)
// 自起 vite preview → 開賽 → 採樣 9 秒證實「主角轉頭+微笑、觀眾舉手人浪」真的會動
// → 0 pageerror / 0 console error → 截圖(臉部特寫/觀眾人浪/全景)→ kill server。
// 用法:node scripts/verify-idle.mjs(先 npm run build)
import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PORT = 5422;
const SHOTS = path.join(ROOT, "scripts", "shots");
mkdirSync(SHOTS, { recursive: true });

// ── 1. 自起 preview server(不佔別人的埠;驗完 kill)──
const server = spawn(
  process.execPath,
  [path.join(ROOT, "node_modules", "vite", "bin", "vite.js"), "preview", "--port", String(PORT), "--strictPort"],
  { cwd: ROOT, stdio: ["ignore", "pipe", "pipe"] },
);
const killServer = () => { try { server.kill(); } catch {} };
process.on("exit", killServer);

await new Promise((resolve, reject) => {
  const t = setTimeout(() => reject(new Error("preview server 15s 內沒起來")), 15000);
  const onData = (buf) => {
    if (String(buf).includes(String(PORT))) { clearTimeout(t); resolve(); }
  };
  server.stdout.on("data", onData);
  server.stderr.on("data", onData);
  server.on("exit", (code) => reject(new Error(`preview server 提前退出 code=${code}(埠被占?)`)));
});

let failed = false;
const fail = (msg) => { failed = true; console.error("  ❌ " + msg); };
const ok = (msg) => console.log("  ✅ " + msg);

const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const pageErrors = [];
  const consoleErrors = [];
  page.on("pageerror", (e) => pageErrors.push(String(e)));
  page.on("console", (m) => { if (m.type() === "error") consoleErrors.push(m.text()); });

  console.log("① 開站+開賽");
  await page.goto(`http://localhost:${PORT}/`, { waitUntil: "load" });
  await page.bringToFront(); // 分頁背景化→RAF 1fps 像凍結(3d-figure-kit 鐵則)
  await page.waitForFunction(() => window.__waterpolo3d && window.__waterpolo3d.players.length > 0);
  await page.click("#startMatchButton");
  await page.waitForFunction(() => ["kickoff", "play"].includes(window.__waterpolo3d.phase));
  ok("比賽已開始");

  console.log("② 採樣 9 秒:主角 headGroup 轉頭+微笑、觀眾手臂/踮起/左右看");
  const s = await page.evaluate(async () => {
    const g = window.__waterpolo3d;
    const p0 = g.players.find((p) => !p.isGK);
    const c0 = g.crowdFigures && g.crowdFigures[0];
    const r = {
      players: g.players.length,
      crowd: g.crowdFigures ? g.crowdFigures.length : 0,
      hasHeadGroup: g.players.every((p) => !!p.visuals.headGroup && !!p.visuals.smile),
      maxHeadYaw: 0, maxSmile: 1,
      armMin: 99, armMax: -99, rigMin: 99, rigMax: -99, swingMin: 9, swingMax: -9,
    };
    // 依「遊戲時間」採樣(headless 軟體渲染 fps 低、dt 夾 0.05 → 遊戲時間比牆鐘慢,
    //   用牆鐘採 9 秒會抓不滿慢頻的左右看週期);牆鐘 90s 保險上限。
    const t0 = performance.now();
    const g0 = g.time;
    await new Promise((resolve) => {
      const tick = () => {
        r.maxHeadYaw = Math.max(r.maxHeadYaw, Math.abs(p0.visuals.headGroup.rotation.y));
        r.maxSmile = Math.max(r.maxSmile, p0.visuals.smile.scale.x);
        if (c0) {
          r.armMin = Math.min(r.armMin, c0.fig.leftArm.pivot.rotation.x);
          r.armMax = Math.max(r.armMax, c0.fig.leftArm.pivot.rotation.x);
          r.rigMin = Math.min(r.rigMin, c0.fig.rig.position.y);
          r.rigMax = Math.max(r.rigMax, c0.fig.rig.position.y);
          r.swingMin = Math.min(r.swingMin, c0.fig.headGroup.rotation.y);
          r.swingMax = Math.max(r.swingMax, c0.fig.headGroup.rotation.y);
        }
        if (g.time - g0 < 9 && performance.now() - t0 < 90000) requestAnimationFrame(tick);
        else resolve();
      };
      requestAnimationFrame(tick);
    });
    return r;
  });
  console.log("  採樣:", JSON.stringify(s));
  if (!s.hasHeadGroup) fail("有球員缺 headGroup/smile");
  if (s.maxHeadYaw > 0.15) ok(`主角 idle 轉頭有動(max |yaw|=${s.maxHeadYaw.toFixed(2)} rad)`);
  else fail(`主角 headGroup 沒在轉頭(max |yaw|=${s.maxHeadYaw.toFixed(3)})`);
  if (s.maxSmile > 1.1) ok(`微笑放大有動(max scale=${s.maxSmile.toFixed(2)})`);
  else fail(`smile.scale 沒放大(max=${s.maxSmile.toFixed(3)})`);
  if (s.crowd >= 18) ok(`前排觀眾人偶 ${s.crowd} 位`);
  else fail(`前排觀眾只有 ${s.crowd} 位`);
  if (s.armMax - s.armMin > 1.2) ok(`觀眾舉手有動(手臂擺幅=${(s.armMax - s.armMin).toFixed(2)} rad)`);
  else fail(`觀眾手臂沒在舉(擺幅=${(s.armMax - s.armMin).toFixed(3)})`);
  if (s.swingMax - s.swingMin > 0.3) ok(`觀眾左右看有動(頭擺幅=${(s.swingMax - s.swingMin).toFixed(2)} rad)`);
  else fail(`觀眾頭沒在左右看`);
  if (s.rigMax - s.rigMin > 0.02) ok(`觀眾歡呼微踮有動(位移=${(s.rigMax - s.rigMin).toFixed(3)} m)`);
  else fail(`觀眾沒有踮起`);

  console.log("③ 截圖(凍結 RAF 手動擺鏡頭,拍完復原)");
  // 臉部特寫:守門員(最穩)正面
  await page.evaluate(() => {
    const g = window.__waterpolo3d;
    cancelAnimationFrame(g._raf);
    const gk = g.getPlayerById("home-gk");
    const gp = gk.visuals.group.position;
    const hy = gp.y + 1.28;
    const dx = Math.sin(gk.heading), dz = Math.cos(gk.heading);
    g.camera.position.set(gp.x + dx * 1.5, hy + 0.22, gp.z + dz * 1.5);
    g.camera.lookAt(gp.x, hy, gp.z);
    g.renderer.render(g.scene, g.camera);
  });
  await page.locator("#gameCanvas").screenshot({ path: path.join(SHOTS, "idle-face-closeup.png") });
  ok("臉部特寫 → scripts/shots/idle-face-closeup.png");

  // 觀眾人浪:拍 +z 側前排(凍結瞬間相位錯開=有人舉手有人放下)
  await page.evaluate(() => {
    const g = window.__waterpolo3d;
    g.camera.position.set(0, 4.2, 5);
    g.camera.lookAt(0, 2.1, 14.55);
    g.renderer.render(g.scene, g.camera);
  });
  await page.locator("#gameCanvas").screenshot({ path: path.join(SHOTS, "idle-crowd-wave.png") });
  ok("觀眾舉手人浪 → scripts/shots/idle-crowd-wave.png");

  // 復原主迴圈+全景
  await page.evaluate(() => {
    const g = window.__waterpolo3d;
    g._raf = null;
    g.startLoop();
  });
  await page.waitForTimeout(1200);
  await page.screenshot({ path: path.join(SHOTS, "idle-overview.png") });
  ok("全景 → scripts/shots/idle-overview.png");

  console.log("④ 錯誤檢查");
  if (pageErrors.length === 0) ok("0 pageerror");
  else fail(`pageerror ×${pageErrors.length}:\n` + pageErrors.join("\n"));
  if (consoleErrors.length === 0) ok("0 console error");
  else fail(`console error ×${consoleErrors.length}:\n` + consoleErrors.join("\n"));
} finally {
  await browser.close();
  killServer();
}

if (failed) { console.error("\n🔴 verify-idle 未過"); process.exit(1); }
console.log("\n🟢 verify-idle 全綠");
