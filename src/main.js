import "./styles.css";
// 3D 水球 main.js —— UI 接線+字幕播報+預烤人聲(絕不 Web Speech)+鍵盤/觸控
// P1(藍帽):WASD 移動、Shift 衝刺打水、空白鍵蓄力射門、J 傳球、K 搶球、L 換人;
// 雙人時 P2(白帽):方向鍵移動、右 Shift 衝刺、Enter 蓄力射門、M 傳球、N 搶球、B 換人。
import { WaterPoloGame, DIFFICULTY_PRESETS, GAME_MODES } from "./game.js";
import { AudioManager } from "./audio.js";
import { loadSettings, saveSettings } from "./storage.js";
import { speakLine, setVoiceEnabled } from "./voice.js";

const $ = (id) => document.getElementById(id);
const ui = {
  canvas: $("gameCanvas"),
  homeScore: $("homeScore"), awayScore: $("awayScore"),
  homeName: $("homeName"), awayName: $("awayName"),
  timeLabel: $("timeLabel"), modeLabel: $("modeLabel"),
  powerPanel: $("powerPanel"), powerFill: $("powerFill"), powerLabel: $("powerLabel"),
  controlsPanel: $("controlsPanel"), controlsHint: $("controlsHint"),
  statusMessage: $("statusMessage"), commentaryBar: $("commentaryBar"), goalFlash: $("goalFlash"),
  touchShoot: $("touchShoot"), touchPass: $("touchPass"), touchSteal: $("touchSteal"), touchSwitch: $("touchSwitch"),
  menuButton: $("menuButton"), audioButton: $("audioButton"), cameraButton: $("cameraButton"),
  fullscreenButton: $("fullscreenButton"),
  matchOverlay: $("matchOverlay"), overlayEyebrow: $("overlayEyebrow"),
  overlayTitle: $("overlayTitle"), overlayText: $("overlayText"),
  overlayMenuButton: $("overlayMenuButton"), overlayReplayButton: $("overlayReplayButton"),
  homeScreen: $("homeScreen"), modeCardGrid: $("modeCardGrid"),
  teamSizeInput: $("teamSizeInput"), matchMinutesInput: $("matchMinutesInput"),
  difficultySelect: $("difficultySelect"), audioSelect: $("audioSelect"),
  startMatchButton: $("startMatchButton"),
};

const settings = loadSettings();
let selectedMode = GAME_MODES[settings.modeId] ? settings.modeId : "vsai";
let selectedDifficulty = DIFFICULTY_PRESETS[settings.difficulty] ? settings.difficulty : "easy";
let audioEnabled = settings.audioEnabled !== false;

const audio = new AudioManager();
audio.setEnabled(audioEnabled);
setVoiceEnabled(audioEnabled);

const game = new WaterPoloGame({ canvas: ui.canvas });
window.__waterpolo3d = game; // dev hook:Playwright 驗證用(3d-game-kit 慣例)

// ── 字幕播報(字幕條 pop)+預烤人聲(有 mp3 才出聲) ──
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
function pushCommentary(text, tone = "info") {
  const bar = ui.commentaryBar;
  if (!bar || !text) return;
  bar.hidden = false;
  bar.dataset.tone = tone;
  bar.textContent = text;
  bar.style.animation = "none";
  void bar.offsetWidth;
  bar.style.animation = "";
}

function teamLabel(team) {
  if (game.modeId === "duel2p") return team === "home" ? "P1 藍帽隊" : "P2 白帽隊";
  return team === "home" ? "你(藍帽)" : "阿福(白帽)";
}

let lastThirtyWarned = false;

game.onEvent = (event) => {
  switch (event.type) {
    case "match-start":
      audio.whistle();
      audio.startCrowd(); // 觀眾環境人聲(07-11 鐵則:觀眾要有聲音)
      lastThirtyWarned = false;
      speakLine("比賽開始!");
      pushCommentary(pick(["哨聲響起,水花四濺,開賽!", "比賽開始——中線發球!", "泳帽戴好,開賽!"]));
      break;
    case "kickoff":
      audio.whistle();
      break;
    case "goal": {
      audio.horn(); audio.cheer(); audio.crowdCheer(1); // 觀眾喝采浪
      speakLine("漂亮的射門,進球了!");
      ui.goalFlash.hidden = false;
      ui.goalFlash.style.animation = "none";
      void ui.goalFlash.offsetWidth;
      ui.goalFlash.style.animation = "";
      setTimeout(() => { ui.goalFlash.hidden = true; }, 1600);
      const t = teamLabel(event.team);
      pushCommentary(pick([
        `GOAL——!${t} 破門得分!${event.homeScore} 比 ${event.awayScore}!`,
        `球進啦!${t} 一記勁射穿越水花!${event.homeScore} 比 ${event.awayScore}!`,
        `漂亮的射門!${t} 得分!`,
      ]), event.team === "home" ? "hot" : "cool");
      break;
    }
    case "save":
      audio.saveThump(); audio.crowdCheer(0.4);
      speakLine("守門員飛身撲救!");
      pushCommentary(pick(["守門員飛身把球拍出!", "被撲出來了!好可惜!", "神撲!門將擋下這球!"]), "cool");
      break;
    case "shoot":
      audio.kick(event.power || 0.7);
      break;
    case "pass":
      audio.passTap();
      break;
    case "steal-try":
      audio.bounce();
      pushCommentary("伸手斷球——撈到一手水花!", "info");
      break;
    case "steal":
      audio.steal();
      speakLine(event.intercept ? "傳球被攔截!" : "斷球成功!");
      pushCommentary(pick([`${teamLabel(event.team)} 把球撈下來了!`, `${teamLabel(event.team)} 斷球成功!`]), event.team === "home" ? "hot" : "cool");
      break;
    case "throwin":
      audio.whistle();
      pushCommentary("球出水道繩——換邊發球!", "info");
      break;
    case "goalkick":
      audio.whistle();
      pushCommentary("球出底線——由守門員發球。", "info");
      break;
    case "bounce":
      audio.bounce();
      break;
    case "match-end": {
      try { if (!['localhost','127.0.0.1'].includes(location.hostname)) {   // -done:玩完一局(t=本局秒數,/stats 使用次數與平均停留吃這個)
        var __dt = Math.round((Date.now() - (window.__matchT0 || Date.now())) / 1000);
        navigator.sendBeacon?.('https://hfpc-play-stats.summer09201017.workers.dev/api/ping?g=waterpolo3d-done&t=' + __dt);
      } } catch (_) {}
      audio.horn(); audio.cheer(); audio.crowdCheer(1);
      speakLine(event.winner === "tie" ? "握手言和,好比賽!" : "終場!比賽結束!");
      ui.matchOverlay.classList.add("visible");
      ui.overlayTitle.textContent = event.title || "比賽結束";
      ui.overlayText.textContent = event.text || `${event.homeScore} 比 ${event.awayScore}`;
      pushCommentary(`終場!${event.homeScore} 比 ${event.awayScore}!兩隊行禮致意!`, "hot");
      break;
    }
    default:
      break;
  }
};

function fmtTime(sec) {
  const s = Math.max(0, Math.ceil(sec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${String(r).padStart(2, "0")}`;
}

game.onHud = (s) => {
  ui.homeScore.textContent = String(s.homeScore);
  ui.awayScore.textContent = String(s.awayScore);
  ui.timeLabel.textContent = fmtTime(s.timeLeft);
  ui.timeLabel.classList.toggle("urgent", s.timeLeft <= 30 && s.phase === "play");
  ui.modeLabel.textContent = s.modeLabel;
  ui.statusMessage.textContent = s.message;
  ui.powerPanel.hidden = !s.meterActive;
  if (s.meterActive) {
    ui.powerFill.style.transform = `scaleX(${Math.min(1, s.meterValue)})`;
    ui.powerLabel.textContent = s.meterTeam === "home" ? "蓄力(藍帽)" : "蓄力(白帽)";
  }
  // 最後 30 秒播報(一場一次)
  if (s.phase === "play" && s.timeLeft <= 30 && !lastThirtyWarned) {
    lastThirtyWarned = true;
    speakLine("最後三十秒,加油!");
    pushCommentary("最後三十秒——把握每一波進攻!", "hot");
  }
};

// ── 鍵盤 ──
const P1_KEYS = { KeyW: "up", KeyS: "down", KeyA: "left", KeyD: "right", ShiftLeft: "sprint" };
const P2_KEYS = { ArrowUp: "up", ArrowDown: "down", ArrowLeft: "left", ArrowRight: "right", ShiftRight: "sprint" };
window.addEventListener("keydown", (e) => {
  if (e.target && ["INPUT", "SELECT", "TEXTAREA"].includes(e.target.tagName)) return;
  if (["Space", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Enter"].includes(e.code)) e.preventDefault();
  if (game.phase === "menu") return;
  audio.unlock();
  const solo = game.modeId !== "duel2p"; // 單人:方向鍵也給 P1(07-11 使用者點名)
  if (P1_KEYS[e.code]) game.controls.p1[P1_KEYS[e.code]] = true;
  if (P2_KEYS[e.code]) game.controls[solo ? "p1" : "p2"][P2_KEYS[e.code]] = true;
  if (e.code === "Space") game.controls.p1.shootHeld = true;
  if (e.code === "Enter") game.controls[solo ? "p1" : "p2"].shootHeld = true;
  if (!e.repeat) {
    if (e.code === "KeyJ") game.passAction("home");
    if (e.code === "KeyK") game.attemptSteal("home"); // 搶球(JKL 同系列排位)
    if (e.code === "KeyL") game.switchPlayer("home");
    if (e.code === "KeyM") game.passAction("away");
    if (e.code === "KeyN") game.attemptSteal("away");
    if (e.code === "KeyB") game.switchPlayer("away");
    if (e.code === "KeyV") game.cycleCameraView();
  }
});
window.addEventListener("keyup", (e) => {
  const solo = game.modeId !== "duel2p";
  if (P1_KEYS[e.code]) game.controls.p1[P1_KEYS[e.code]] = false;
  if (P2_KEYS[e.code]) game.controls[solo ? "p1" : "p2"][P2_KEYS[e.code]] = false;
  if (e.code === "Space") { game.controls.p1.shootHeld = false; game.releaseShot("home"); }
  if (e.code === "Enter") { game.controls[solo ? "p1" : "p2"].shootHeld = false; game.releaseShot(solo ? "home" : "away"); }
});
window.addEventListener("blur", () => {
  // 切視窗清輸入(輸入三保險,arcade-game-kit 慣例)
  for (const k of Object.keys(game.controls.p1)) game.controls.p1[k] = false;
  for (const k of Object.keys(game.controls.p2)) game.controls.p2[k] = false;
});

// ── 觸控 ──
ui.touchShoot.addEventListener("pointerdown", (e) => { e.preventDefault(); audio.unlock(); game.controls.p1.shootHeld = true; });
ui.touchShoot.addEventListener("pointerup", (e) => { e.preventDefault(); game.controls.p1.shootHeld = false; game.releaseShot("home"); });
ui.touchPass.addEventListener("click", () => { audio.unlock(); game.passAction("home"); });
ui.touchSteal.addEventListener("click", () => { audio.unlock(); game.attemptSteal("home"); });
ui.touchSwitch.addEventListener("click", () => { audio.unlock(); game.switchPlayer("home"); });

// 觸控虛擬搖桿:按住畫面左半拖曳=游泳方向(手機沒有 WASD)
let joyPointer = null;
let joyOrigin = null;
ui.canvas.addEventListener("pointerdown", (e) => {
  if (game.phase === "menu" || game.phase === "done") return;
  if (e.clientX > window.innerWidth * 0.55) return; // 右半留給按鈕
  joyPointer = e.pointerId;
  joyOrigin = { x: e.clientX, y: e.clientY };
  audio.unlock();
});
window.addEventListener("pointermove", (e) => {
  if (joyPointer === null || e.pointerId !== joyPointer || !joyOrigin) return;
  const dx = e.clientX - joyOrigin.x;
  const dy = e.clientY - joyOrigin.y;
  const dead = 14;
  game.controls.p1.left = dx < -dead;
  game.controls.p1.right = dx > dead;
  game.controls.p1.up = dy < -dead;
  game.controls.p1.down = dy > dead;
  game.controls.p1.sprint = Math.hypot(dx, dy) > 90;
});
const joyEnd = (e) => {
  if (joyPointer === null || e.pointerId !== joyPointer) return;
  joyPointer = null;
  joyOrigin = null;
  game.controls.p1.left = game.controls.p1.right = game.controls.p1.up = game.controls.p1.down = false;
  game.controls.p1.sprint = false;
};
window.addEventListener("pointerup", joyEnd);
window.addEventListener("pointercancel", joyEnd);

// ── HUD 鈕 ──
ui.cameraButton.addEventListener("click", () => { audio.uiTap(); game.cycleCameraView(); });
ui.fullscreenButton.addEventListener("click", () => {
  audio.uiTap();
  if (document.fullscreenElement) {
    document.exitFullscreen().catch(() => {});
  } else {
    document.documentElement.requestFullscreen().catch(() => {});
  }
});
ui.menuButton.addEventListener("click", () => {
  audio.uiTap();
  audio.stopCrowd(); // 回選單:停觀眾環境音
  game.phase = "menu";
  ui.homeScreen.classList.add("visible");
  ui.matchOverlay.classList.remove("visible");
});
ui.audioButton.addEventListener("click", () => {
  audioEnabled = !audioEnabled;
  audio.setEnabled(audioEnabled);
  setVoiceEnabled(audioEnabled);
  ui.audioButton.textContent = audioEnabled ? "音效開啟" : "音效靜音";
  persist();
});
ui.audioSelect.addEventListener("change", (e) => {
  audioEnabled = e.target.value === "on";
  audio.setEnabled(audioEnabled);
  setVoiceEnabled(audioEnabled);
  ui.audioButton.textContent = audioEnabled ? "音效開啟" : "音效靜音";
  persist();
});

// ── 主選單 ──
function persist() {
  saveSettings({ modeId: selectedMode, difficulty: selectedDifficulty, audioEnabled, teamSize: readTeamSize(), matchMinutes: readMatchMinutes() });
}
const readTeamSize = () => Math.max(1, Math.min(5, parseInt(ui.teamSizeInput.value, 10) || 3));
const readMatchMinutes = () => Math.max(1, Math.min(5, parseInt(ui.matchMinutesInput.value, 10) || 2));

function syncMenu() {
  for (const card of ui.modeCardGrid.querySelectorAll(".mode-card")) {
    card.classList.toggle("selected", card.dataset.mode === selectedMode);
  }
  ui.difficultySelect.value = selectedDifficulty;
  ui.audioSelect.value = audioEnabled ? "on" : "off";
  if (settings.teamSize) ui.teamSizeInput.value = String(settings.teamSize);
  if (settings.matchMinutes) ui.matchMinutesInput.value = String(settings.matchMinutes);
}
ui.modeCardGrid.addEventListener("click", (e) => {
  const card = e.target.closest(".mode-card");
  if (!card) return;
  audio.unlock(); audio.uiTap();
  selectedMode = card.dataset.mode;
  syncMenu();
});
ui.difficultySelect.addEventListener("change", (e) => { selectedDifficulty = e.target.value; persist(); });

ui.startMatchButton.addEventListener("click", () => {
  window.__matchT0 = Date.now();   // -done beacon 用:本局開始時間
  audio.unlock(); audio.uiTap();
  persist();
  game.applyPresentation({
    modeId: selectedMode,
    difficulty: selectedDifficulty,
    teamSize: readTeamSize(),
    matchMinutes: readMatchMinutes(),
  });
  ui.homeScreen.classList.remove("visible");
  ui.matchOverlay.classList.remove("visible");
  ui.controlsPanel.hidden = false;
  ui.controlsHint.textContent = selectedMode === "duel2p"
    ? "P1:WASD+左Shift+空白鍵+J傳/K搶/L換 ・ P2:方向鍵+右Shift+Enter+M傳/N搶/B換 ・ V 視角"
    : "WASD 或 ↑↓←→ 游泳 ・ Shift 衝刺打水 ・ 空白鍵按住蓄力放開射門 ・ J 傳球 ・ K 搶球 ・ L 換人 ・ V 視角";
  game.startMatch();
});

ui.overlayReplayButton.addEventListener("click", () => {
  audio.uiTap();
  ui.matchOverlay.classList.remove("visible");
  game.startMatch();
});
ui.overlayMenuButton.addEventListener("click", () => {
  audio.uiTap();
  ui.matchOverlay.classList.remove("visible");
  game.phase = "menu";
  ui.homeScreen.classList.add("visible");
});

syncMenu();

// dev(localhost)不註冊 SW——SW 快取會讓每次改動都吃到「上一版」(3d-game-kit SW 地雷)
if ("serviceWorker" in navigator && !["localhost", "127.0.0.1"].includes(location.hostname)) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js").catch(() => {});
  });
}


// ── 真實停留 -dwell(07-25 廣佈:開頁到離開單發回報,手機安全;/stats 真實平均+最近一次)──
(function () {
  if (["localhost", "127.0.0.1"].includes(location.hostname)) return;
  var _dwT0 = Date.now(), _dwSent = false;
  function _dwLeave() {
    if (_dwSent) return; _dwSent = true;
    var s = Math.round((Date.now() - _dwT0) / 1000);
    if (s >= 3 && s <= 1800 && navigator.sendBeacon)
      navigator.sendBeacon("https://hfpc-play-stats.summer09201017.workers.dev/api/ping?g=waterpolo3d-dwell&t=" + s);
  }
  document.addEventListener("visibilitychange", function () { if (document.visibilityState === "hidden") _dwLeave(); });
  window.addEventListener("pagehide", _dwLeave);
})();
