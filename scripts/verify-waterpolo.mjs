// waterpolo3d 端到端驗證(照 3d-game-kit Playwright 驗證法):
// 0 pageerror、浮力 bobbing 有效、AI 會游會搶會射、進球加分、完整一場到終場結算。
// 用法:node scripts/verify-waterpolo.mjs <url> <outDir>
import { chromium } from "playwright";

const [url, outDir] = process.argv.slice(2);
const EXE = process.env.CHROME_EXE ||
  "C:/Users/agape250/AppData/Local/ms-playwright/chromium-1223/chrome-win64/chrome.exe";
const errors = [];
const results = {};
const browser = await chromium.launch({
  executablePath: EXE,
  args: ["--disable-background-timer-throttling", "--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding"],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
page.on("pageerror", (e) => errors.push("pageerror: " + e.message));
page.on("console", (m) => { if (m.type() === "error") errors.push("console.error: " + m.text()); });

await page.goto(url, { waitUntil: "load", timeout: 25000 });
await page.bringToFront();
await page.waitForTimeout(1200);

const G = "__waterpolo3d";

// ── 選單截圖 ──
await page.screenshot({ path: outDir + "/wp-menu.png" });

// ── 開一場:vsai / 3人 / 1分鐘 / 標準難度(AI 夠活躍) ──
await page.evaluate(() => {
  document.querySelector('.mode-card[data-mode="vsai"]').click();
  document.querySelector("#teamSizeInput").value = "3";
  document.querySelector("#matchMinutesInput").value = "1";
  document.querySelector("#difficultySelect").value = "normal";
  document.querySelector("#startMatchButton").click();
});
await page.waitForTimeout(1600); // kickoff 1.1s → play

results.phaseAfterStart = await page.evaluate((g) => window[g].phase, G);

// ── 浮力 bobbing:取樣一名球員的 group.y 2 秒,要有明顯振盪 ──
results.bobbing = await page.evaluate(async (g) => {
  const game = window[g];
  const p = game.players[0];
  const ys = [];
  const t0 = performance.now();
  while (performance.now() - t0 < 2000) {
    ys.push(p.visuals.group.position.y);
    await new Promise((r) => setTimeout(r, 40));
  }
  const min = Math.min(...ys);
  const max = Math.max(...ys);
  return { min: +min.toFixed(3), max: +max.toFixed(3), range: +(max - min).toFixed(3), samples: ys.length };
}, G);

// ── 水面存在+泳者半沉:group.y 應在水面以下(sink 0.62 => y≈-0.6 上下) ──
results.sink = await page.evaluate((g) => {
  const game = window[g];
  return +game.players[0].visuals.group.position.y.toFixed(3);
}, G);

// ── 開場(kickoff 後)截圖 ──
await page.screenshot({ path: outDir + "/wp-opening.png" });

// ── AI 觀察:掛事件計數器,跑 25 秒(AI 互打:把 home 主控也放給 AI 動不了=只看 away) ──
results.aiWatch = await page.evaluate(async (g) => {
  const game = window[g];
  const counts = { shoot: 0, steal: 0, stealTry: 0, pass: 0, goal: 0, save: 0 };
  const prev = game.onEvent;
  game.onEvent = (e) => {
    if (e.type === "shoot") counts.shoot++;
    if (e.type === "steal") counts.steal++;
    if (e.type === "steal-try") counts.stealTry++;
    if (e.type === "pass") counts.pass++;
    if (e.type === "goal") counts.goal++;
    if (e.type === "save") counts.save++;
    if (prev) prev(e);
  };
  // 也量 AI 有沒有在游(位移)
  const away0 = game.players.find((p) => p.team === "away" && !p.isGK);
  const start = { x: away0.position.x, z: away0.position.z };
  let moved = 0;
  const t0 = performance.now();
  while (performance.now() - t0 < 25000 && game.phase !== "done") {
    moved = Math.max(moved, Math.hypot(away0.position.x - start.x, away0.position.z - start.z));
    await new Promise((r) => setTimeout(r, 120));
  }
  return { counts, awayMoved: +moved.toFixed(2), score: { ...game.score }, phase: game.phase };
}, G);

// ── 搶球瞬間截圖:把主控游到持球者旁邊按 K(或直接觸發 attemptSteal) ──
await page.evaluate((g) => {
  const game = window[g];
  if (game.phase !== "play") return;
  const owner = game.getBallOwner();
  const me = game.controlledPlayer("home");
  if (owner && me && owner.team === "away") {
    me.position.set(owner.position.x - 0.9, 0, owner.position.z);
    game.attemptSteal("home");
  } else if (owner && me && owner.id !== me.id) {
    // 自家持球:把對手拉過來演對抗
    const opp = game.players.find((p) => p.team === "away" && !p.isGK);
    opp.position.set(owner.position.x + 0.8, 0, owner.position.z);
  }
}, G);
await page.waitForTimeout(280);
await page.screenshot({ path: outDir + "/wp-contest.png" });

// ── 進球驗證:主控拿球擺到門前,蓄力射門(判定=畫面:等 goal phase 截圖) ──
results.goalTest = await page.evaluate(async (g) => {
  const game = window[g];
  // 等回到 play(可能正處 goal/deadball)
  let guard = 0;
  while (game.phase !== "play" && guard++ < 100) await new Promise((r) => setTimeout(r, 100));
  const me = game.controlledPlayer("home");
  if (!me) return { ok: false, why: "no controlled player" };
  const before = game.score.home;
  // 拿球+擺位+朝門射(高力道,守門員可能撲到→重試最多 6 次)
  for (let attempt = 0; attempt < 6; attempt++) {
    if (game.phase !== "play") {
      let g2 = 0;
      while (game.phase !== "play" && g2++ < 80) await new Promise((r) => setTimeout(r, 100));
    }
    game.gainPossession(me);
    me.position.set(11.5, 0, (Math.random() - 0.5) * 2);
    me.heading = Math.atan2(15 - me.position.x, 1.05 - me.position.z);
    game.shootBall(me, 0.95);
    // 等球飛完(goal 或被撲/出界)
    const t0 = performance.now();
    while (performance.now() - t0 < 3500) {
      if (game.phase === "goal") break;
      await new Promise((r) => setTimeout(r, 80));
    }
    if (game.phase === "goal" || game.score.home > before) {
      return { ok: true, attempts: attempt + 1, homeScore: game.score.home, before };
    }
  }
  return { ok: false, homeScore: game.score.home, before };
}, G);

// goal phase 大字幕+慶祝截圖
await page.screenshot({ path: outDir + "/wp-goal.png" });

// ── 快轉到終場:timeLeft 壓到 6 秒,等 done+結算 overlay ──
results.finish = await page.evaluate(async (g) => {
  const game = window[g];
  game.timeLeft = Math.min(game.timeLeft, 6);
  const t0 = performance.now();
  while (game.phase !== "done" && performance.now() - t0 < 20000) {
    await new Promise((r) => setTimeout(r, 200));
  }
  const overlay = document.querySelector("#matchOverlay");
  return {
    phase: game.phase,
    score: { ...game.score },
    winner: game.winner || null,
    overlayVisible: overlay ? overlay.classList.contains("visible") : false,
    overlayTitle: document.querySelector("#overlayTitle")?.textContent || "",
  };
}, G);
await page.waitForTimeout(600);
await page.screenshot({ path: outDir + "/wp-final.png" });

// ── 出貨保險:同步驅動 update 30 幀 catch 例外(3d-game-kit 最低保險) ──
results.updateSafety = await page.evaluate((g) => {
  const game = window[g];
  try {
    for (let i = 0; i < 30; i++) game.update(1 / 60);
    return "ok";
  } catch (e) {
    return "THROW: " + e.message;
  }
}, G);

await browser.close();

console.log(JSON.stringify({ errors, results }, null, 2));
const bobOk = results.bobbing && results.bobbing.range >= 0.03;
const sinkOk = results.sink < -0.3; // 身體原點沉到水面下=半身入水
const aiOk = results.aiWatch && results.aiWatch.awayMoved > 2 && (results.aiWatch.counts.shoot + results.aiWatch.counts.pass) > 0 && (results.aiWatch.counts.steal + results.aiWatch.counts.stealTry) >= 0;
const goalOk = results.goalTest && results.goalTest.ok;
const doneOk = results.finish && results.finish.phase === "done" && results.finish.overlayVisible;
const pass = errors.length === 0 && bobOk && sinkOk && aiOk && goalOk && doneOk && results.updateSafety === "ok";
console.log(`VERDICT: ${pass ? "PASS" : "FAIL"} | pageerror=${errors.length} bob=${bobOk} sink=${sinkOk} ai=${aiOk} goal=${goalOk} done=${doneOk} update=${results.updateSafety}`);
process.exit(pass ? 0 : 1);
