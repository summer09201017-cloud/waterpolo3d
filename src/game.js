// 3D 水球:單一 class(場景+狀態機+規則+AI+動畫),不碰 DOM(照 3d-game-kit 三件套)
// 底座=soccer3d(球+球門+兩隊+傳射+守門員+AI 三腦);水地基(浮力/水面/水花/游泳手感)
// 全部集中在 src/water.js——之後「約拿落海」聖經皮直接搬那一檔收割。
import * as THREE from "three";
import {
  WATER, SWIM, waterHeightAt, createWaterSurface, applyBuoyancy, applySwimMotion,
  SplashSystem, createLaneRope,
} from "./water.js";
// ★idle 生動(3d-figure-kit/idle-life.js 可搬資產):主角偶爾轉頭+微笑、前排觀眾舉手人浪
import { animateIdleHead, animateCrowdCheer, EAR_SAFE_PHI } from "./idle-life.js";

export const DIFFICULTY_LABELS = {
  kids: "幼兒",
  child: "兒童",
  easy: "入門",
  normal: "標準",
  hard: "職業",
};

// 五檔難度:AI 游速/射門準度/斷球率/守門員遞增(量值鐵則:玩法數字集中這裡;寧可偏簡單)
export const DIFFICULTY_PRESETS = {
  kids:   { aiMove: 0.48, aiShoot: 0.32, steal: 0.24, gkSave: 0.2,  gkSpeed: 0.45, userAssist: 1.5 },
  child:  { aiMove: 0.62, aiShoot: 0.46, steal: 0.38, gkSave: 0.35, gkSpeed: 0.6,  userAssist: 1.3 },
  easy:   { aiMove: 0.78, aiShoot: 0.58, steal: 0.52, gkSave: 0.5,  gkSpeed: 0.78, userAssist: 1.15 },
  normal: { aiMove: 0.95, aiShoot: 0.7,  steal: 0.66, gkSave: 0.64, gkSpeed: 0.95, userAssist: 1 },
  hard:   { aiMove: 1.08, aiShoot: 0.82, steal: 0.8,  gkSave: 0.78, gkSpeed: 1.1,  userAssist: 0.92 },
};

export const GAME_MODES = {
  vsai: { id: "vsai", label: "對戰 AI" },
  duel2p: { id: "duel2p", label: "雙人同機" },
};

// 水球池(公尺):長 30(x 軸,球門在 x=±15)× 寬 20(z 軸,水道繩在 z=±10)
export const FIELD = {
  LENGTH: 30,
  WIDTH: 20,
  GOAL_WIDTH: 3,
  GOAL_HEIGHT: 0.9, // 水面以上 0.9m(真水球規格)
};
const HALF_LEN = FIELD.LENGTH / 2;
const HALF_WID = FIELD.WIDTH / 2;
const BALL_RADIUS = 0.22;
const BALL_FLOAT = 0.1; // 球心離水面高度(半浮半沉)
const BASE_SWIM_SPEED = SWIM.maxSpeed; // 游泳=比陸上慢(soccer 4.4 → 2.7)
const SPRINT_MUL = SWIM.sprintMul;
const DRIBBLE_OFFSET = 0.6; // 帶球:球漂在頭前的水面上(真水球帶球)
const PICKUP_DIST = 0.66;
const STEAL_DIST = 1.0;
const PICKUP_MAX_SPEED = 10; // 球太快(射門)接不住,先讓命運/物理演完
const GRAVITY = 12; // 水球拋物線比足球飄

// ★J 鍵傳球慘案防呆(3d-game-kit 記載):出手 0.35s 內傳球者不可自接、
// 0.12s 內非目標不可接——否則「下一幀最近的人=自己」自接無限循環。
export const PASS_PASSER_LOCK = 0.35;
export const PASS_OTHERS_LOCK = 0.12;

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}
function rand(min, max) {
  return min + Math.random() * (max - min);
}
function randSigned(amount) {
  return rand(-amount, amount);
}
function distXZ(a, b) {
  return Math.hypot(a.x - b.x, a.z - b.z);
}

// ── 純規則函數(node 可直接驗證) ──

// 進球判定:球心越過底線、在門柱內、低於橫楣(attackDir=+1 表示攻 x=+15 的門)
export function isGoal(pos, attackDir) {
  if (attackDir === 1 ? pos.x < HALF_LEN : pos.x > -HALF_LEN) return false;
  return Math.abs(pos.z) < FIELD.GOAL_WIDTH / 2 && pos.y < FIELD.GOAL_HEIGHT + 0.15;
}

// 出界分類:邊線=界外(水道繩外)/ 底線(非進球)=守方發球
export function classifyOut(pos) {
  if (Math.abs(pos.z) > HALF_WID) return { type: "throwin", side: pos.z > 0 ? 1 : -1 };
  if (Math.abs(pos.x) > HALF_LEN) return { type: "goalline", end: pos.x > 0 ? 1 : -1 };
  return null;
}

// 傳球自接防呆:回傳 playerId 現在可不可以接球
export function canCatchBall(ballState, playerId) {
  if (ballState.passerId && playerId === ballState.passerId && ballState.freeTimer < PASS_PASSER_LOCK) {
    return false;
  }
  if (ballState.passTargetId && playerId !== ballState.passTargetId && ballState.freeTimer < PASS_OTHERS_LOCK) {
    return false;
  }
  return true;
}

// ── 場景建構 ──

// 池底磁磚紋理(透過半透明水面看到=游泳池即視感)
function createPoolBottomTexture() {
  const canvas = document.createElement("canvas");
  canvas.width = 1024;
  canvas.height = 768;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#bfe3f2";
  ctx.fillRect(0, 0, 1024, 768);
  // 磁磚縫
  ctx.strokeStyle = "#9cccdf";
  ctx.lineWidth = 2;
  for (let x = 0; x <= 1024; x += 32) {
    ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, 768); ctx.stroke();
  }
  for (let y = 0; y <= 768; y += 32) {
    ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(1024, y); ctx.stroke();
  }
  // 深藍水道導引線(泳池風)
  ctx.fillStyle = "#2b5f8c";
  for (const fz of [0.25, 0.5, 0.75]) {
    ctx.fillRect(0, 768 * fz - 8, 1024, 16);
  }
  // 中線(紅)
  ctx.fillStyle = "#c23b3b";
  ctx.fillRect(1024 / 2 - 6, 0, 12, 768);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;
  return texture;
}

function createBallTexture() {
  // 水球:黃底+藍色抓握紋+紅腰線
  const canvas = document.createElement("canvas");
  canvas.width = 256;
  canvas.height = 128;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#ffd23f";
  ctx.fillRect(0, 0, 256, 128);
  ctx.strokeStyle = "#1d5fa8";
  ctx.lineWidth = 7;
  for (let i = 0; i < 4; i++) {
    ctx.beginPath();
    ctx.moveTo(i * 64 + 20, 0);
    ctx.bezierCurveTo(i * 64 - 12, 44, i * 64 + 52, 84, i * 64 + 20, 128);
    ctx.stroke();
  }
  ctx.strokeStyle = "#e8503a";
  ctx.lineWidth = 5;
  ctx.beginPath();
  ctx.moveTo(0, 64);
  ctx.lineTo(256, 64);
  ctx.stroke();
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

export class WaterPoloGame {
  constructor({ canvas }) {
    this.canvas = canvas;

    this.modeId = "vsai";
    this.difficulty = "easy";
    this.teamSize = 3; // 每隊場上人數(不含守門員);量值鐵則:1~5 玩家輸入
    this.matchMinutes = 2; // 計時賽制:1~5 分鐘

    this.phase = "menu"; // menu / kickoff / play / deadball / goal / done
    this.message = "選擇模式後開始比賽。";
    this.score = { home: 0, away: 0 };
    this.timeLeft = 120;
    this.deadTimer = 0;
    this.goalTimer = 0;
    this.pendingKickoffTeam = "home";
    this.cameraShake = 0;
    this.cameraView = 0; // 五檔:0=斜俯視 1=180°對面 2=高空俯瞰 3=左門後 4=右門後(V 鍵循環)
    this.time = 0;
    this.hudTimer = 0;

    this.onHud = null;
    this.onEvent = null;

    // 操作旗標(main.js 設定;p1=藍帽隊,p2=白帽隊雙人模式)
    this.controls = {
      p1: { up: false, down: false, left: false, right: false, sprint: false, shootHeld: false },
      p2: { up: false, down: false, left: false, right: false, sprint: false, shootHeld: false },
    };
    this.meters = {
      home: { active: false, value: 0 },
      away: { active: false, value: 0 },
    };
    this.selected = { home: null, away: null };

    this.players = [];
    this.ball = {
      mesh: null,
      position: new THREE.Vector3(0, BALL_FLOAT, 0),
      velocity: new THREE.Vector3(),
      inWater: true,
      ownerId: null,
      passerId: null,
      passTargetId: null,
      freeTimer: 99,
      lastTouchTeam: "home",
      pendingShot: null,
      interceptTried: new Set(),
    };
    this.netShake = { 1: 0, "-1": 0 };
    this.goalNets = {};
    this.goalGroups = {};

    // ── Three 場景 ──
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x0a1626);
    this.scene.fog = new THREE.Fog(0x0a1626, 40, 85);

    this.camera = new THREE.PerspectiveCamera(50, 1, 0.1, 200);
    this._camPos = new THREE.Vector3(0, 12, 15);
    this._camLook = new THREE.Vector3(0, 0, 0);
    this._camFocus = new THREE.Vector3(0, 0, 0);
    this.camera.position.copy(this._camPos);

    const hemi = new THREE.HemisphereLight(0xbdd8ff, 0x123246, 0.9);
    this.scene.add(hemi);
    const sun = new THREE.DirectionalLight(0xfff2d8, 1.15);
    sun.position.set(-12, 24, 10);
    this.scene.add(sun);

    this.buildPool();
    this.buildGoals();
    this.buildStands();
    this.buildBall();
    this.buildAimArrows();
    this.createTeams();
    this.layoutKickoff("home");

    this.clock = new THREE.Clock();
    window.addEventListener("resize", () => this.resize());
    this.resize();
    this.startLoop();
  }

  emitEvent(type, payload = {}) {
    if (this.onEvent) this.onEvent({ type, ...payload });
  }

  get preset() {
    return DIFFICULTY_PRESETS[this.difficulty] || DIFFICULTY_PRESETS.easy;
  }

  attackDir(team) {
    return team === "home" ? 1 : -1; // 藍帽攻 x=+15、白帽攻 x=-15
  }

  teamOf(id) {
    return id && id.startsWith("home") ? "home" : "away";
  }

  getPlayerById(id) {
    return this.players.find((p) => p.id === id) || null;
  }

  getBallOwner() {
    return this.ball.ownerId ? this.getPlayerById(this.ball.ownerId) : null;
  }

  getTeamPlayers(team, { includeGK = true } = {}) {
    return this.players.filter((p) => p.team === team && (includeGK || !p.isGK));
  }

  isUserTeam(team) {
    return team === "home" || this.modeId === "duel2p";
  }

  // ── 場景建構 ──

  buildPool() {
    // 池底(在水面下 1.9m,透過半透明水面看到)
    const bottom = new THREE.Mesh(
      new THREE.PlaneGeometry(FIELD.LENGTH + 4, FIELD.WIDTH + 4),
      new THREE.MeshStandardMaterial({ map: createPoolBottomTexture(), roughness: 0.85 }),
    );
    bottom.rotation.x = -Math.PI / 2;
    bottom.position.y = -1.9;
    this.scene.add(bottom);

    // 池壁(四面,白磁磚)
    const wallMat = new THREE.MeshStandardMaterial({ color: 0xd8ecf4, roughness: 0.7 });
    const mkWall = (w, h, x, z, ry) => {
      const wall = new THREE.Mesh(new THREE.PlaneGeometry(w, h), wallMat);
      wall.position.set(x, -0.95, z);
      wall.rotation.y = ry;
      this.scene.add(wall);
    };
    mkWall(FIELD.LENGTH + 4, 1.9, 0, (FIELD.WIDTH + 4) / 2, Math.PI);
    mkWall(FIELD.LENGTH + 4, 1.9, 0, -(FIELD.WIDTH + 4) / 2, 0);
    mkWall(FIELD.WIDTH + 4, 1.9, (FIELD.LENGTH + 4) / 2, 0, -Math.PI / 2);
    mkWall(FIELD.WIDTH + 4, 1.9, -(FIELD.LENGTH + 4) / 2, 0, Math.PI / 2);

    // ★水面(水地基②:sailing3d 水色+CPU 頂點波;半透明看得到泳者下半身)
    this.water = createWaterSurface({
      width: FIELD.LENGTH + 4,
      length: FIELD.WIDTH + 4,
      segX: 64,
      segZ: 44,
      color: WATER.colorPool,
    });
    this.scene.add(this.water.mesh);

    // 池畔地板:四塊框板圍出池口(米白止滑磚)
    const deckMat = new THREE.MeshStandardMaterial({ color: 0xcfd8d4, roughness: 1 });
    const PW = FIELD.LENGTH + 4; // 池口寬(x)
    const PD = FIELD.WIDTH + 4;  // 池口深(z)
    const frame = [
      { w: 110, d: (80 - PD) / 2, x: 0, z: PD / 2 + (80 - PD) / 4 },
      { w: 110, d: (80 - PD) / 2, x: 0, z: -(PD / 2 + (80 - PD) / 4) },
      { w: (110 - PW) / 2, d: PD, x: PW / 2 + (110 - PW) / 4, z: 0 },
      { w: (110 - PW) / 2, d: PD, x: -(PW / 2 + (110 - PW) / 4), z: 0 },
    ];
    for (const f of frame) {
      const slab = new THREE.Mesh(new THREE.BoxGeometry(f.w, 0.5, f.d), deckMat);
      slab.position.set(f.x, 0.05, f.z);
      this.scene.add(slab);
    }
    // 池緣(白色收邊)
    const rimMat = new THREE.MeshStandardMaterial({ color: 0xf2f6f4, roughness: 0.6 });
    for (const side of [-1, 1]) {
      const rimZ = new THREE.Mesh(new THREE.BoxGeometry(PW + 0.6, 0.34, 0.3), rimMat);
      rimZ.position.set(0, 0.16, side * (PD / 2 + 0.15));
      this.scene.add(rimZ);
      const rimX = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.34, PD + 0.6), rimMat);
      rimX.position.set(side * (PW / 2 + 0.15), 0.16, 0);
      this.scene.add(rimX);
    }

    // ★賽場水道繩(水地基②:紅黃浮球串,隨浪起伏;借 sailing3d 浮筒界線)
    this.laneRopes = [
      createLaneRope(this.scene, { from: { x: -HALF_LEN, z: HALF_WID }, to: { x: HALF_LEN, z: HALF_WID } }),
      createLaneRope(this.scene, { from: { x: -HALF_LEN, z: -HALF_WID }, to: { x: HALF_LEN, z: -HALF_WID } }),
      createLaneRope(this.scene, { from: { x: -HALF_LEN, z: -HALF_WID }, to: { x: -HALF_LEN, z: HALF_WID } }),
      createLaneRope(this.scene, { from: { x: HALF_LEN, z: -HALF_WID }, to: { x: HALF_LEN, z: HALF_WID } }),
    ];

    // ★水花系統(水地基④:出手/入水/搶球共用)
    this.splash = new SplashSystem(this.scene);
  }

  buildGoals() {
    for (const end of [1, -1]) {
      const group = new THREE.Group();
      const postMat = new THREE.MeshStandardMaterial({ color: 0xf6f8fa, roughness: 0.4 });
      const gw = FIELD.GOAL_WIDTH;
      const gh = FIELD.GOAL_HEIGHT;
      const r = 0.06;

      for (const side of [-1, 1]) {
        const post = new THREE.Mesh(new THREE.CylinderGeometry(r, r, gh + 0.3, 10), postMat);
        post.position.set(0, (gh + 0.3) / 2 - 0.3, (side * gw) / 2);
        group.add(post);
      }
      const bar = new THREE.Mesh(new THREE.CylinderGeometry(r, r, gw + r * 2, 10), postMat);
      bar.rotation.x = Math.PI / 2;
      bar.position.set(0, gh, 0);
      group.add(bar);

      // 紅白浮標門柱帽(水球門的經典紅白條)
      const capMat = new THREE.MeshStandardMaterial({ color: 0xe8503a, roughness: 0.5 });
      for (const side of [-1, 1]) {
        const cap = new THREE.Mesh(new THREE.CylinderGeometry(r * 1.6, r * 1.6, 0.22, 10), capMat);
        cap.position.set(0, gh - 0.12, (side * gw) / 2);
        group.add(cap);
      }

      // 球網:分段 Box wireframe;進球時晃動
      const net = new THREE.Mesh(
        new THREE.BoxGeometry(0.9, gh + 0.7, gw, 3, 6, 8),
        new THREE.MeshBasicMaterial({ color: 0xffffff, wireframe: true, transparent: true, opacity: 0.26 }),
      );
      net.position.set(end * 0.55, gh / 2 - 0.35, 0);
      group.add(net);

      group.position.set(end * HALF_LEN, 0, 0);
      this.scene.add(group);
      this.goalNets[end] = net;
      this.goalGroups[end] = group;
    }
  }

  buildStands() {
    // 池畔看台:邊線兩側三層
    const colors = [0x274a6d, 0x315a82, 0x3b6a97];
    for (const side of [-1, 1]) {
      for (let tier = 0; tier < 3; tier++) {
        const stand = new THREE.Mesh(
          new THREE.BoxGeometry(38, 1.5, 2.4),
          new THREE.MeshStandardMaterial({ color: colors[tier], roughness: 0.9 }),
        );
        stand.position.set(0, 0.75 + tier * 1.3, side * (HALF_WID + 5 + tier * 2.2));
        this.scene.add(stand);
      }
    }
    for (const end of [-1, 1]) {
      const stand = new THREE.Mesh(
        new THREE.BoxGeometry(2.4, 2.4, 22),
        new THREE.MeshStandardMaterial({ color: 0x2c5276, roughness: 0.9 }),
      );
      stand.position.set(end * (HALF_LEN + 6), 1.2, 0);
      this.scene.add(stand);
    }
    this.buildCrowd();
    this.buildCrowdFront();
  }

  // 觀眾臉部鐵則(07-11 使用者拍板,racket3d 範式):膚色頭+彩衣身+眼白/瞳孔+嘴,臉朝池子。
  // 5 個 InstancedMesh 顧效能;長邊看台在 ±z→面 -z、底線看台在 ±x→面 -x(逐人算朝向)。
  buildCrowd() {
    const LONG = 60;
    const ENDS = 16;
    const N = LONG * 2 + ENDS * 2;
    const heads = new THREE.InstancedMesh(new THREE.SphereGeometry(0.16, 8, 8), new THREE.MeshStandardMaterial({ roughness: 0.9 }), N);
    const torsos = new THREE.InstancedMesh(new THREE.BoxGeometry(0.24, 0.3, 0.16), new THREE.MeshStandardMaterial({ roughness: 1 }), N);
    const eyesW = new THREE.InstancedMesh(new THREE.SphereGeometry(0.032, 6, 6), new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.4 }), N * 2);
    const pupils = new THREE.InstancedMesh(new THREE.SphereGeometry(0.016, 5, 5), new THREE.MeshStandardMaterial({ color: 0x1a1a1a }), N * 2);
    const mouths = new THREE.InstancedMesh(new THREE.SphereGeometry(0.03, 6, 6), new THREE.MeshStandardMaterial({ color: 0x8a2e2e }), N);
    const dummy = new THREE.Object3D();
    const palette = [0xe86a5a, 0x5aa1e8, 0xe8c95a, 0x7fd48a, 0xc98ae0, 0xf2f2f2];
    const skins = [0xf2c89a, 0xe6b183, 0xd9a06f];
    const pickC = (a) => a[Math.floor(Math.random() * a.length)];
    const put = (inst, idx, x, y, z, sx = 1, sy = 1, sz = 1, ry = 0) => {
      dummy.position.set(x, y, z);
      dummy.rotation.set(0, ry, 0);
      dummy.scale.set(sx, sy, sz);
      dummy.updateMatrix();
      inst.setMatrixAt(idx, dummy.matrix);
    };
    const seats = [];
    for (const side of [-1, 1]) {
      for (let k = 0; k < LONG; k++) {
        seats.push({ x: rand(-18, 18), y: rand(2.2, 3.0), z: side * (HALF_WID + rand(5.4, 9.4)), fx: 0, fz: -side });
      }
    }
    for (const end of [-1, 1]) {
      for (let k = 0; k < ENDS; k++) {
        seats.push({ x: end * (HALF_LEN + rand(5.6, 8.6)), y: rand(2.2, 3.0), z: rand(-10, 10), fx: -end, fz: 0 });
      }
    }
    for (let i = 0; i < seats.length; i++) {
      const s = seats[i];
      const fx = s.fx, fz = s.fz;
      const px = -fz, pz = fx;
      const yaw = Math.atan2(fx, fz);
      put(heads, i, s.x, s.y, s.z);
      heads.setColorAt(i, new THREE.Color(pickC(skins)));
      put(torsos, i, s.x, s.y - 0.3, s.z, 1, 1, 1, yaw);
      torsos.setColorAt(i, new THREE.Color(pickC(palette)));
      put(eyesW, i * 2, s.x + fx * 0.115 + px * 0.062, s.y + 0.035, s.z + fz * 0.115 + pz * 0.062);
      put(eyesW, i * 2 + 1, s.x + fx * 0.115 - px * 0.062, s.y + 0.035, s.z + fz * 0.115 - pz * 0.062);
      put(pupils, i * 2, s.x + fx * 0.145 + px * 0.062, s.y + 0.035, s.z + fz * 0.145 + pz * 0.062);
      put(pupils, i * 2 + 1, s.x + fx * 0.145 - px * 0.062, s.y + 0.035, s.z + fz * 0.145 - pz * 0.062);
      if (i % 2 === 0) put(mouths, i, s.x + fx * 0.13, s.y - 0.055, s.z + fz * 0.13, 1.8, 0.45, 0.5, yaw);
      else put(mouths, i, s.x + fx * 0.135, s.y - 0.05, s.z + fz * 0.135, 0.8, 1.0, 0.8, yaw);
    }
    for (const inst of [heads, torsos, eyesW, pupils, mouths]) inst.instanceMatrix.needsUpdate = true;
    if (heads.instanceColor) heads.instanceColor.needsUpdate = true;
    if (torsos.instanceColor) torsos.instanceColor.needsUpdate = true;
    this.crowd = heads;
    this.scene.add(heads, torsos, eyesW, pupils, mouths);
  }

  // ★前排觀眾(idle 生動,3d-figure-kit 範式):兩側長邊看台第一層改放「個別人偶」
  //   (torso+headGroup+雙臂+腿),每幀 animateCrowdCheer 舉手歡呼人浪+左右看;
  //   後排 InstancedMesh 觀眾保留當靜態背景。相位=座號×0.9+對側偏移(決定性,禁 Math.random)。
  //   耳前無髮鐵律:露髮者髮兩件式——①頭頂瓜皮帽(theta 0→0.32π,高於眉/眼/耳)
  //   ②後腦半球用 EAR_SAFE_PHI(phi 1.06π~1.94π)——兩鬢與耳前露臉頰+耳朵,絕不用單片 wedge。
  buildCrowdFront() {
    this.crowdFigures = [];
    const shirts = [0xe86a5a, 0x5aa1e8, 0xe8c95a, 0x7fd48a, 0xc98ae0, 0xf2f2f2];
    const skins = [0xf2c89a, 0xe6b183, 0xd9a06f];
    const hairs = [0x3a2a1c, 0x1f1a14, 0x5c4028, 0x6e6e6e];
    const dark = new THREE.MeshBasicMaterial({ color: 0x1a1a1a });
    const white = new THREE.MeshBasicMaterial({ color: 0xffffff });
    const pants = new THREE.MeshStandardMaterial({ color: 0x2e3440, roughness: 1 });

    const mkFan = (shirtC, skinC, hairC) => {
      const rig = new THREE.Group();
      const shirt = new THREE.MeshStandardMaterial({ color: shirtC, roughness: 1 });
      const skin = new THREE.MeshStandardMaterial({ color: skinC, roughness: 0.9 });
      const hair = new THREE.MeshStandardMaterial({ color: hairC, roughness: 0.95 });
      // 腿+軀幹
      for (const side of [-1, 1]) {
        const leg = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.34, 0.1), pants);
        leg.position.set(side * 0.07, 0.17, 0);
        rig.add(leg);
      }
      const torso = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.42, 0.17), shirt);
      torso.position.y = 0.55;
      rig.add(torso);
      // ★補雙臂(pivot=肩、joint=肘;animateCrowdCheer 靠這兩個樞紐舉手)
      const mkArm = (side) => {
        const pivot = new THREE.Group();
        pivot.position.set(side * 0.19, 0.72, 0);
        const upper = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.2, 0.07), shirt);
        upper.position.y = -0.1;
        pivot.add(upper);
        const joint = new THREE.Group();
        joint.position.y = -0.2;
        const fore = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.18, 0.06), skin);
        fore.position.y = -0.09;
        joint.add(fore);
        const hand = new THREE.Mesh(new THREE.SphereGeometry(0.045, 8, 8), skin);
        hand.position.y = -0.19;
        joint.add(hand);
        pivot.add(joint);
        rig.add(pivot);
        return { pivot, joint };
      };
      const leftArm = mkArm(-1);
      const rightArm = mkArm(1);
      // 頭臉群組(樞紐=頭中心;左右看時整顆頭連臉連髮一起轉)
      const headGroup = new THREE.Group();
      headGroup.position.set(0, 0.92, 0);
      rig.add(headGroup);
      const head = new THREE.Mesh(new THREE.SphereGeometry(0.155, 12, 12), skin);
      headGroup.add(head);
      for (const side of [-1, 1]) {
        const eye = new THREE.Mesh(new THREE.SphereGeometry(0.028, 6, 6), white);
        eye.position.set(side * 0.055, 0.02, 0.125);
        headGroup.add(eye);
        const pupil = new THREE.Mesh(new THREE.SphereGeometry(0.014, 5, 5), dark);
        pupil.position.set(side * 0.055, 0.02, 0.148);
        headGroup.add(pupil);
        const brow = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.013, 0.012), dark);
        brow.position.set(side * 0.055, 0.075, 0.135);
        brow.rotation.z = -side * 0.15;
        headGroup.add(brow);
        // 耳朵:獨立幾何、不被髮遮(耳前露臉頰)
        const ear = new THREE.Mesh(new THREE.SphereGeometry(0.032, 6, 6), skin);
        ear.position.set(side * 0.15, 0, 0);
        ear.scale.set(0.55, 1, 0.8);
        headGroup.add(ear);
      }
      const smile = new THREE.Mesh(new THREE.TorusGeometry(0.045, 0.01, 6, 12, Math.PI), dark);
      smile.position.set(0, -0.05, 0.13);
      smile.rotation.z = Math.PI;
      headGroup.add(smile);
      // 髮兩件式①:頭頂瓜皮帽(theta 0→0.32π,只蓋頭頂,高於眉/眼/耳)
      const hairCap = new THREE.Mesh(
        new THREE.SphereGeometry(0.163, 12, 8, 0, Math.PI * 2, 0, Math.PI * 0.32),
        hair,
      );
      hairCap.position.y = 0.012;
      headGroup.add(hairCap);
      // 髮兩件式②:後腦半球用 EAR_SAFE_PHI(phi 1.06π~1.94π=只蓋耳後,前緣停在耳後)
      const hairBack = new THREE.Mesh(
        new THREE.SphereGeometry(0.163, 12, 8, EAR_SAFE_PHI.start, EAR_SAFE_PHI.end - EAR_SAFE_PHI.start, Math.PI * 0.2, Math.PI * 0.52),
        hair,
      );
      hairBack.position.y = 0.012;
      headGroup.add(hairBack);
      return { rig, headGroup, leftArm, rightArm };
    };

    // 兩側長邊看台第一層前緣各 9 位(x 均勻;配色=座號取模,決定性)
    const PER_SIDE = 9;
    let seat = 0;
    for (const side of [-1, 1]) {
      for (let k = 0; k < PER_SIDE; k++) {
        const fan = mkFan(shirts[seat % shirts.length], skins[seat % skins.length], hairs[seat % hairs.length]);
        const x = -16 + (32 / (PER_SIDE - 1)) * k;
        const rigY = 1.5; // 第一層看台頂面
        fan.rig.position.set(x, rigY, side * (HALF_WID + 4.55));
        fan.rig.rotation.y = side > 0 ? Math.PI : 0; // 臉朝池子
        this.scene.add(fan.rig);
        // 相位=座號×0.9+對側偏移(決定性)
        this.crowdFigures.push({ fig: fan, phase: k * 0.9 + (side > 0 ? 1.7 : 0), rigY });
        seat += 1;
      }
    }
  }

  // 蓄力瞄準線(07-11 拍板折衷版):按住射門時前方伸出箭頭虛線,左右微調方向
  buildAimArrows() {
    this.aimArrows = {};
    const make = (color) => {
      const group = new THREE.Group();
      for (let i = 0; i < 7; i++) {
        const seg = new THREE.Mesh(
          new THREE.PlaneGeometry(0.14, 0.42),
          new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.85, side: THREE.DoubleSide, depthWrite: false }),
        );
        seg.rotation.x = -Math.PI / 2;
        seg.position.set(0, 0.22, 0.7 + i * 0.72);
        group.add(seg);
      }
      const head = new THREE.Mesh(
        new THREE.ConeGeometry(0.24, 0.5, 10),
        new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.95 }),
      );
      head.rotation.x = Math.PI / 2;
      head.position.set(0, 0.24, 0.7 + 7 * 0.72);
      group.add(head);
      group.visible = false;
      this.scene.add(group);
      return group;
    };
    this.aimArrows.home = make(0xffe070);
    this.aimArrows.away = make(0x38a9ff);
  }

  buildBall() {
    const mesh = new THREE.Mesh(
      new THREE.SphereGeometry(BALL_RADIUS, 20, 16),
      new THREE.MeshStandardMaterial({ map: createBallTexture(), roughness: 0.45 }),
    );
    mesh.position.copy(this.ball.position);
    this.scene.add(mesh);
    this.ball.mesh = mesh;
  }

  // 泳者(★臉部鐵則:白眼珠+瞳孔+眉毛+微笑;膚色 emissive 0x8a7355/0.5 背光也看得清)
  // 裝束寫實:泳帽兩隊色(含護耳側片+下顎帶)+泳褲;水中只見上半身,臉仍完整。
  makeSwimmer(capColor, trunksColor) {
    const g = new THREE.Group();
    g.rotation.order = "YXZ"; // 先轉向再前傾:泳姿前傾(rotation.x)才會跟著面向,不會變側翻
    const cap = new THREE.MeshStandardMaterial({ color: capColor, roughness: 0.55 });
    const trunks = new THREE.MeshStandardMaterial({ color: trunksColor, roughness: 0.9 });
    const skin = new THREE.MeshStandardMaterial({
      color: 0xf2d8b0, roughness: 0.7, emissive: 0x8a7355, emissiveIntensity: 0.5,
    });
    const dark = new THREE.MeshBasicMaterial({ color: 0x25201a });
    const white = new THREE.MeshBasicMaterial({ color: 0xffffff });

    // 腿(pivot 在髖;水中打水小幅擺動,透過半透明水面隱約可見)
    const mkLeg = (x) => {
      const pivot = new THREE.Group();
      pivot.position.set(x, 0.52, 0);
      const leg = new THREE.Mesh(new THREE.BoxGeometry(0.15, 0.5, 0.15), skin);
      leg.position.y = -0.26;
      pivot.add(leg);
      const foot = new THREE.Mesh(new THREE.BoxGeometry(0.15, 0.07, 0.2), skin);
      foot.position.set(0, -0.5, 0.04);
      pivot.add(foot);
      g.add(pivot);
      return pivot;
    };
    const legL = mkLeg(-0.11);
    const legR = mkLeg(0.11);

    // 泳褲+赤膊軀幹
    const hip = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.2, 0.24), trunks);
    hip.position.y = 0.58;
    g.add(hip);
    const torso = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.44, 0.24), skin);
    torso.position.y = 0.9;
    g.add(torso);

    // 手臂(pivot 在肩;游泳=輪臂划水)
    const mkArm = (x) => {
      const pivot = new THREE.Group();
      pivot.position.set(x, 1.06, 0);
      const arm = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.42, 0.1), skin);
      arm.position.y = -0.2;
      pivot.add(arm);
      const hand = new THREE.Mesh(new THREE.SphereGeometry(0.06, 8, 8), skin);
      hand.position.y = -0.44;
      pivot.add(hand);
      g.add(pivot);
      return pivot;
    };
    const armL = mkArm(-0.27);
    const armR = mkArm(0.27);

    // 頭+臉(面向 +z;mesh.rotation.y=heading 控面向)
    // ★idle 生動:頭+五官+泳帽整組收進 headGroup(樞紐=頭中心 y1.28,H(y)=y−1.28 → 群組前後
    //   視覺零位移),轉頭時整顆頭連臉連帽一起轉。外層 g 仍管朝向(rotation.y=heading)、
    //   內層 headGroup 只給 animateIdleHead「偶爾看一下」用。
    const HEAD_Y = 1.28;
    const H = (y) => y - HEAD_Y;
    const headGroup = new THREE.Group();
    headGroup.position.set(0, HEAD_Y, 0);
    g.add(headGroup);
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.17, 16, 16), skin);
    head.position.y = H(1.28);
    headGroup.add(head);
    // 泳帽:半球罩住頭頂+兩側護耳片+下顎帶(裝束寫實鐵則;帽簷停眉上不蓋眼、
    //   護耳片只貼耳位、耳前露臉頰=耳前無髮鐵律;泳帽下無露髮)
    const capDome = new THREE.Mesh(new THREE.SphereGeometry(0.178, 16, 12, 0, Math.PI * 2, 0, Math.PI * 0.52), cap);
    capDome.position.y = H(1.3);
    headGroup.add(capDome);
    for (const side of [-1, 1]) {
      const ear = new THREE.Mesh(new THREE.CircleGeometry(0.062, 10), cap);
      ear.position.set(side * 0.172, H(1.27), 0);
      ear.rotation.y = side * Math.PI / 2;
      headGroup.add(ear);
      const earB = ear.clone();
      earB.rotation.y = -side * Math.PI / 2;
      headGroup.add(earB);
    }
    const strap = new THREE.Mesh(new THREE.TorusGeometry(0.172, 0.014, 6, 16, Math.PI), cap);
    strap.position.y = H(1.26);
    strap.rotation.z = Math.PI;
    headGroup.add(strap);

    const eyeL = new THREE.Mesh(new THREE.SphereGeometry(0.036, 10, 10), white);
    eyeL.position.set(-0.062, H(1.32), 0.135);
    headGroup.add(eyeL);
    const eyeR = eyeL.clone();
    eyeR.position.x = 0.062;
    headGroup.add(eyeR);
    const pupilL = new THREE.Mesh(new THREE.SphereGeometry(0.017, 8, 8), dark);
    pupilL.position.set(-0.062, H(1.32), 0.165);
    headGroup.add(pupilL);
    const pupilR = pupilL.clone();
    pupilR.position.x = 0.062;
    headGroup.add(pupilR);
    const browL = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.015, 0.014), dark);
    browL.position.set(-0.062, H(1.375), 0.15);
    browL.rotation.z = 0.16;
    headGroup.add(browL);
    const browR = browL.clone();
    browR.position.x = 0.062;
    browR.rotation.z = -0.16;
    headGroup.add(browR);
    const smile = new THREE.Mesh(new THREE.TorusGeometry(0.05, 0.011, 8, 12, Math.PI), dark);
    smile.position.set(0, H(1.22), 0.15);
    smile.rotation.z = Math.PI;
    headGroup.add(smile);

    // 控制紅圈+持球圈(漂在水面上)
    const selRing = new THREE.Mesh(
      new THREE.RingGeometry(0.34, 0.46, 28),
      new THREE.MeshBasicMaterial({ color: 0xff2020, transparent: true, opacity: 0.9, side: THREE.DoubleSide, depthWrite: false }),
    );
    selRing.rotation.x = -Math.PI / 2;
    selRing.visible = false;
    g.add(selRing);
    const possRing = new THREE.Mesh(
      new THREE.RingGeometry(0.5, 0.6, 28),
      new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.35, side: THREE.DoubleSide, depthWrite: false }),
    );
    possRing.rotation.x = -Math.PI / 2;
    possRing.visible = false;
    g.add(possRing);

    return { group: g, legL, legR, armL, armR, selRing, possRing, headGroup, smile };
  }

  createTeams() {
    // 清舊隊伍(人數改變要重建+清舊 mesh;量值鐵則)
    for (const p of this.players) this.scene.remove(p.visuals.group);
    this.players = [];

    // 泳帽兩隊色:藍帽(深藍)vs 白帽(真水球慣例);守門員=紅帽(真水球守門員慣例)
    const teamDefs = [
      { team: "home", cap: 0x1d5fa8, trunks: 0x14335c, gkCap: 0xd8332a },
      { team: "away", cap: 0xf2f5f7, trunks: 0x3a3f47, gkCap: 0xd8332a },
    ];
    for (const def of teamDefs) {
      for (let i = 0; i < this.teamSize; i++) {
        this.addPlayer(`${def.team}-${i}`, def.team, false, i, def.cap, def.trunks);
      }
      this.addPlayer(`${def.team}-gk`, def.team, true, this.teamSize, def.gkCap, 0x22262e);
    }
    this.selected.home = `home-${Math.floor((this.teamSize - 1) / 2)}`;
    this.selected.away = this.modeId === "duel2p" ? `away-${Math.floor((this.teamSize - 1) / 2)}` : null;
  }

  addPlayer(id, team, isGK, roleIndex, cap, trunks) {
    const visuals = this.makeSwimmer(cap, trunks);
    this.scene.add(visuals.group);
    this.players.push({
      id, team, isGK, roleIndex, visuals,
      position: new THREE.Vector3(),
      velocity: new THREE.Vector3(),
      heading: 0,
      cooldown: 0,
      decisionTimer: rand(0.2, 0.6),
      strokeT: 0, // 出手/搶球動作計時
      diveT: 0,
      diveSide: 0,
      holdT: 0,
      animPhase: rand(0, 6),
      wakeT: rand(0, 0.4), // 游動尾波水花節流
      // ★idle 生動:各角色轉頭相位/週期錯開(決定性,不整齊劃一)
      glancePhase: roleIndex * 1.9 + (team === "home" ? 0 : 3.1),
      glancePeriod: 5.2 + ((roleIndex + (team === "home" ? 0 : 1)) % 3) * 0.9,
    });
  }

  // ── 佈陣/開球 ──

  laneZ(index, count) {
    if (count <= 1) return 0;
    return ((index - (count - 1) / 2) * (FIELD.WIDTH - 7)) / (count - 1);
  }

  layoutKickoff(kickTeam) {
    const kickIdx = Math.floor((this.teamSize - 1) / 2);
    for (const p of this.players) {
      const d = this.attackDir(p.team);
      if (p.isGK) {
        p.position.set(-d * (HALF_LEN - 0.8), 0, 0);
      } else if (p.team === kickTeam && p.roleIndex === kickIdx) {
        p.position.set(-d * 0.9, 0, 0);
      } else {
        const rank = p.roleIndex % 2 === 0 ? 3.5 : 6.5;
        p.position.set(-d * rank, 0, this.laneZ(p.roleIndex, this.teamSize));
      }
      p.velocity.set(0, 0, 0);
      p.heading = this.attackDir(p.team) > 0 ? Math.PI / 2 : -Math.PI / 2;
      p.cooldown = 0;
      p.strokeT = 0;
      p.diveT = 0;
      p.holdT = 0;
    }
    const kicker = this.getPlayerById(`${kickTeam}-${kickIdx}`);
    this.ball.position.set(0, BALL_FLOAT, 0);
    this.ball.velocity.set(0, 0, 0);
    this.ball.inWater = true;
    this.ball.ownerId = kicker ? kicker.id : null;
    this.ball.passerId = null;
    this.ball.passTargetId = null;
    this.ball.pendingShot = null;
    this.ball.freeTimer = 99;
    this.ball.lastTouchTeam = kickTeam;
    this.ball.interceptTried = new Set();
    if (this.isUserTeam(kickTeam) && kicker) this.selected[kickTeam] = kicker.id;
    this.cancelMeter("home");
    this.cancelMeter("away");
  }

  applyPresentation({ modeId, difficulty, teamSize, matchMinutes }) {
    if (modeId && GAME_MODES[modeId]) this.modeId = modeId;
    if (difficulty && DIFFICULTY_PRESETS[difficulty]) this.difficulty = difficulty;
    const size = clamp(Math.round(Number(teamSize) || this.teamSize), 1, 5);
    if (size !== this.teamSize) {
      this.teamSize = size;
      this.createTeams();
    } else {
      // 模式改變也要重設控制權
      this.selected.home = `home-${Math.floor((this.teamSize - 1) / 2)}`;
      this.selected.away = this.modeId === "duel2p" ? `away-${Math.floor((this.teamSize - 1) / 2)}` : null;
    }
    if (Number.isFinite(Number(matchMinutes))) {
      this.matchMinutes = clamp(Math.round(Number(matchMinutes)), 1, 5);
    }
  }

  startMatch() {
    this.score = { home: 0, away: 0 };
    this.timeLeft = this.matchMinutes * 60;
    this.pendingKickoffTeam = Math.random() < 0.5 ? "home" : "away";
    this.layoutKickoff(this.pendingKickoffTeam);
    this.phase = "kickoff";
    this.deadTimer = 1.1;
    this.message = "比賽開始——中線發球!";
    this.emitEvent("match-start", { kickTeam: this.pendingKickoffTeam });
    this.pushHud();
  }

  // ── 操作 API(main.js 呼叫) ──

  controlledPlayer(team) {
    const id = this.selected[team];
    return id ? this.getPlayerById(id) : null;
  }

  releaseShot(team) {
    if (this.phase !== "play") {
      this.cancelMeter(team);
      return;
    }
    const meter = this.meters[team];
    const player = this.controlledPlayer(team);
    if (!meter.active || !player || this.ball.ownerId !== player.id) {
      this.cancelMeter(team);
      return;
    }
    const power = 0.3 + 0.7 * meter.value;
    this.cancelMeter(team);
    this.shootBall(player, power);
  }

  cancelMeter(team) {
    this.meters[team].active = false;
    this.meters[team].value = 0;
  }

  passAction(team) {
    if (this.phase !== "play") return;
    const owner = this.getBallOwner();
    const player = this.controlledPlayer(team);
    if (!owner || !player || owner.id !== player.id) return;
    const target = this.nearestTeammate(owner);
    if (target) {
      this.cancelMeter(team);
      this.passBall(owner, target);
    }
  }

  // ★水中對抗(水地基③):伸手斷球+推擠。溫柔規則:沒有犯規哨、沒有罰出場,
  // 搶到就搶到、搶不到只是撲空一手水花——競技可以有,懲罰戲劇化不可以有。
  attemptSteal(team) {
    if (this.phase !== "play") return;
    const player = this.controlledPlayer(team);
    const owner = this.getBallOwner();
    if (!player || !owner || owner.team === team || player.isGK) return;
    if (player.stealCd > 0) return;
    player.stealCd = 0.9;
    const dist = distXZ(player.position, owner.position);
    // 撲抄突進:朝持球者划一把水(一定看得到動作+水花)
    const lunge = owner.position.clone().sub(player.position).setY(0);
    if (lunge.lengthSq() > 0.01) {
      lunge.normalize();
      player.velocity.addScaledVector(lunge, 3.6);
    }
    player.strokeT = 0.3;
    this.splash.spawn(player.position.x, player.position.z, 0.55, this.time);
    if (dist < 1.8 && Math.random() < 0.55) {
      const victim = owner;
      this.gainPossession(player);
      // 推擠:被斷球的人被輕輕推開一小段(水中對抗的畫面證據)
      const push = victim.position.clone().sub(player.position).setY(0);
      if (push.lengthSq() > 0.01) victim.velocity.addScaledVector(push.normalize(), 1.8);
      victim.cooldown = 0.9;
      this.splash.spawn(victim.position.x, victim.position.z, 0.7, this.time);
      this.message = team === "home" ? "伸手一撈——斷球成功!" : "白帽隊把球撈走了!";
      this.emitEvent("steal", { team });
    } else {
      this.message = "伸手斷球——撈到一手水花!";
      this.emitEvent("steal-try", {});
    }
  }

  switchPlayer(team) {
    if (this.phase !== "play" && this.phase !== "deadball") return;
    const owner = this.getBallOwner();
    if (owner && owner.team === team && !owner.isGK) return; // 持球時控制自動跟球員
    const fielders = this.getTeamPlayers(team, { includeGK: false })
      .sort((a, b) => distXZ(a.position, this.ball.position) - distXZ(b.position, this.ball.position));
    if (!fielders.length) return;
    const current = this.selected[team];
    const next = fielders[0].id === current && fielders.length > 1 ? fielders[1] : fielders[0];
    this.selected[team] = next.id;
    this.emitEvent("switch", { team });
  }

  cycleCameraView() {
    this.cameraView = (this.cameraView + 1) % 5; // 五視角(07-11)
    const names = ["斜俯視", "對面視角", "高空俯瞰", "左門後", "右門後"];
    this.message = `視角切換:${names[this.cameraView]}。`;
    this.emitEvent("camera", { view: this.cameraView });
    this.pushHud();
  }

  // ── 傳球/射門/搶斷 ──

  nearestTeammate(passer) {
    const mates = this.getTeamPlayers(passer.team, { includeGK: false })
      .filter((p) => p.id !== passer.id)
      .sort((a, b) => distXZ(a.position, passer.position) - distXZ(b.position, passer.position));
    if (mates.length) return mates[0];
    const gk = this.getPlayerById(`${passer.team}-gk`);
    return gk && gk.id !== passer.id ? gk : null;
  }

  passBall(passer, target) {
    if (!passer || !target || this.ball.ownerId !== passer.id) return;
    const start = passer.position.clone();
    start.y = 0.9; // 出手點:舉在頭側的手
    const lead = target.position.clone().addScaledVector(target.velocity, 0.35);
    const delta = lead.sub(start);
    delta.y = 0;
    const dist = Math.max(0.8, delta.length());
    const speed = clamp(dist * 1.4, 5.5, 9.5);
    delta.normalize();

    this.ball.ownerId = null;
    this.ball.passerId = passer.id; // ★0.35s 內傳球者不可自接
    this.ball.passTargetId = target.id;
    this.ball.freeTimer = 0;
    this.ball.pendingShot = null;
    this.ball.inWater = false;
    this.ball.lastTouchTeam = passer.team;
    this.ball.interceptTried = new Set();
    this.ball.position.copy(start);
    this.ball.velocity.set(delta.x * speed, 1.6, delta.z * speed);

    passer.strokeT = 0.32;
    passer.heading = Math.atan2(delta.x, delta.z);
    // ★傳球出手濺水花(水地基④)
    this.splash.spawn(passer.position.x, passer.position.z, 0.5, this.time);
    this.emitEvent("pass", { team: passer.team });
  }

  shootBall(shooter, power) {
    if (!shooter || this.ball.ownerId !== shooter.id) return;
    power = clamp(power, 0.2, 1);
    const dir = new THREE.Vector3(Math.sin(shooter.heading), 0, Math.cos(shooter.heading));
    const speed = 7 + 8 * power;
    const start = shooter.position.clone().addScaledVector(dir, 0.4);
    start.y = 1.0; // 舉臂過頭射門

    this.ball.ownerId = null;
    this.ball.passerId = shooter.id; // 射門者 0.35s 內也不可自接(同慘案防呆)
    this.ball.passTargetId = null;
    this.ball.freeTimer = 0;
    this.ball.inWater = false;
    this.ball.lastTouchTeam = shooter.team;
    this.ball.interceptTried = new Set();
    this.ball.position.copy(start);
    this.ball.velocity.set(dir.x * speed, 0.4 + 1.6 * power, dir.z * speed);
    shooter.strokeT = 0.36;
    // ★射門出手大水花(水地基④):撐出水面的那一下
    this.splash.spawn(shooter.position.x, shooter.position.z, 0.85, this.time);

    // 先擲命運再演軌跡(判定=畫面):算球到門線的落點,決定守門員撲不撲得到
    const d = this.attackDir(shooter.team);
    const vx = this.ball.velocity.x;
    let pending = null;
    if (vx * d > 2) {
      const t = (d * HALF_LEN - start.x) / vx;
      if (t > 0 && t < 3) {
        const zAt = start.z + this.ball.velocity.z * t;
        const yAt = start.y + this.ball.velocity.y * t - 0.5 * GRAVITY * t * t;
        const onTarget = Math.abs(zAt) < FIELD.GOAL_WIDTH / 2 - 0.12 && yAt > -0.1 && yAt < FIELD.GOAL_HEIGHT;
        const gk = this.getPlayerById(`${shooter.team === "home" ? "away" : "home"}-gk`);
        if (onTarget && gk) {
          const saveBase = this.saveChanceFor(gk.team);
          const centerFactor = 0.65 + 0.75 * (1 - Math.abs(zAt) / (FIELD.GOAL_WIDTH / 2));
          const powerFactor = 1.12 - 0.38 * power;
          const willSave = Math.random() < clamp(saveBase * centerFactor * powerFactor, 0.02, 0.92);
          pending = { save: willSave, gkId: gk.id, zAt, yAt, end: d, shooterTeam: shooter.team };
          gk.diveSide = Math.sign(zAt - gk.position.z) || (Math.random() < 0.5 ? 1 : -1);
          if (!willSave) gk.diveSide *= Math.random() < 0.55 ? -1 : 1; // 沒撲到=撲慢/撲錯邊的演出
          gk.diveT = 0.9;
          gk.diveTargetZ = willSave ? zAt : clamp(-zAt * 0.6, -1.3, 1.3);
        }
      }
    }
    this.ball.pendingShot = pending;
    this.emitEvent("shoot", { team: shooter.team, power });
  }

  saveChanceFor(gkTeam) {
    // vsai:白帽(AI)守門員吃難度檔再打七折(07-11 慣例:AI 門將太強射不進);
    //   你的守門員=AI 代守,預設擋約 50%。
    if (this.modeId === "duel2p") return 0.55;
    if (gkTeam === "away") return this.preset.gkSave * 0.7;
    return 0.5;
  }

  gainPossession(player) {
    this.ball.ownerId = player.id;
    this.ball.passerId = null;
    this.ball.passTargetId = null;
    this.ball.pendingShot = null;
    this.ball.freeTimer = 99;
    this.ball.velocity.set(0, 0, 0);
    this.ball.inWater = true;
    this.ball.lastTouchTeam = player.team;
    this.ball.interceptTried = new Set();
    if (!player.isGK && this.isUserTeam(player.team)) {
      this.selected[player.team] = player.id; // 進攻控制自動跟持球者
    }
    if (player.isGK) player.holdT = 0;
  }

  // ── 主更新 ──

  startLoop() {
    if (this._raf) return; // 防雙迴圈(底座 constructor+main.js 各叫一次的雷)
    const loop = () => {
      const dt = Math.min(this.clock.getDelta(), 0.05);
      this.time += dt;
      this.update(dt);
      this.renderFrame(dt);
      this._raf = requestAnimationFrame(loop);
    };
    this._raf = requestAnimationFrame(loop);
  }

  update(dt) {
    if (this.phase === "menu" || this.phase === "done") return;

    for (const p of this.players) {
      if (p.cooldown > 0) p.cooldown = Math.max(0, p.cooldown - dt);
      p.stealCd = Math.max(0, (p.stealCd || 0) - dt);
      if (p.strokeT > 0) p.strokeT = Math.max(0, p.strokeT - dt);
      if (p.diveT > 0) p.diveT = Math.max(0, p.diveT - dt);
    }
    if (!this.ball.ownerId) this.ball.freeTimer += dt;

    if (this.phase === "goal") {
      this.goalTimer -= dt;
      if (this.goalTimer <= 0) {
        if (this.timeLeft <= 0) {
          this.endMatch();
        } else {
          this.layoutKickoff(this.pendingKickoffTeam);
          this.phase = "kickoff";
          this.deadTimer = 1.1;
          this.message = "回到中線,重新發球!";
          this.emitEvent("kickoff", { team: this.pendingKickoffTeam });
        }
      }
      this.updateBallStick();
      this.hudTick(dt);
      return;
    }

    if (this.phase === "kickoff" || this.phase === "deadball") {
      this.deadTimer -= dt;
      this.updateBallStick();
      if (this.deadTimer <= 0) {
        this.phase = "play";
        this.pushHud();
      }
      this.hudTick(dt);
      return;
    }

    // phase === "play":計時賽制,時間到=終場哨
    this.timeLeft = Math.max(0, this.timeLeft - dt);
    if (this.timeLeft <= 0) {
      this.endMatch();
      return;
    }

    this.handleUserTeam("home", this.controls.p1, dt);
    if (this.modeId === "duel2p") this.handleUserTeam("away", this.controls.p2, dt);
    this.updateAI(dt);
    this.updateGoalkeepers(dt);
    this.updateBall(dt);
    this.updateSteals(dt);
    this.separatePlayers(dt);
    this.hudTick(dt);
  }

  hudTick(dt) {
    this.hudTimer -= dt;
    // 蓄力中逐幀更新(蓄力條要即時,07-11 跨遊戲統一修)
    if (this.meters.home.active || this.meters.away.active || this.hudTimer <= 0) {
      this.hudTimer = 0.12;
      this.pushHud();
    }
  }

  moveInputDir(ctl) {
    let x = (ctl.right ? 1 : 0) - (ctl.left ? 1 : 0);
    let z = (ctl.down ? 1 : 0) - (ctl.up ? 1 : 0);
    if (this.cameraView === 1) {
      x = -x;
      z = -z; // 對面視角:操作跟著畫面翻轉
    }
    if (!x && !z) return null;
    const v = new THREE.Vector3(x, 0, z);
    v.normalize();
    return v;
  }

  handleUserTeam(team, ctl, dt) {
    const player = this.controlledPlayer(team);
    if (!player) return;
    const meter = this.meters[team];
    const ownsBall = this.ball.ownerId === player.id;

    // 蓄力射門:按住空白鍵充能(帶球才有)
    if (ctl.shootHeld && ownsBall) {
      if (!meter.active) {
        meter.active = true;
        meter.value = 0;
      }
      meter.value = Math.min(1, meter.value + dt * 1.15);
    } else if (meter.active && !ctl.shootHeld) {
      meter.active = false;
      meter.value = 0;
    }
    if (meter.active && !ownsBall) this.cancelMeter(team);

    if (meter.active) {
      // 蓄力=瞄準狀態:左右微調方向,人踩水定住;放開射出
      let rot = (ctl.right ? 1 : 0) - (ctl.left ? 1 : 0);
      if (this.cameraView === 1) rot = -rot;
      player.heading += rot * 2.3 * dt;
      player.velocity.multiplyScalar(Math.max(0, 1 - dt * 6));
      this.applyPlayerMotion(player, dt);
      return;
    }
    const dir = this.moveInputDir(ctl);
    const assist = team === "home" && this.modeId === "vsai" ? Math.min(this.preset.userAssist, 1.2) : 1;
    // ★游泳手感(水地基①):慣性大——desired 是「想去的方向」,速度慢慢跟上
    const desired = new THREE.Vector3();
    if (dir) {
      const speed = BASE_SWIM_SPEED * (ctl.sprint ? SPRINT_MUL : 1) * assist;
      desired.set(dir.x * speed, 0, dir.z * speed);
      player.heading = Math.atan2(dir.x, dir.z);
    }
    applySwimMotion(player.velocity, desired, dt);
    this.applyPlayerMotion(player, dt);
  }

  applyPlayerMotion(player, dt) {
    player.position.addScaledVector(player.velocity, dt);
    const pad = player.isGK ? 0.3 : -0.3; // 守門員可貼門線,球員可稍出繩追球
    player.position.x = clamp(player.position.x, -HALF_LEN - pad, HALF_LEN + pad);
    player.position.z = clamp(player.position.z, -HALF_WID - pad, HALF_WID + pad);
    // 游動尾波:速度夠快時間歇灑小水花(水地基④)
    const sp = Math.hypot(player.velocity.x, player.velocity.z);
    if (sp > 1.4) {
      player.wakeT -= dt;
      if (player.wakeT <= 0) {
        player.wakeT = 0.34 - Math.min(0.18, sp * 0.04);
        this.splash.spawn(player.position.x, player.position.z, 0.16, this.time);
      }
    }
  }

  movePlayerTo(player, target, dt, speedMul) {
    const delta = new THREE.Vector3(target.x - player.position.x, 0, target.z - player.position.z);
    const dist = delta.length();
    const desired = new THREE.Vector3();
    if (dist >= 0.12) {
      delta.normalize();
      const speed = BASE_SWIM_SPEED * speedMul * Math.min(1, dist / 1.2 + 0.35);
      desired.set(delta.x * speed, 0, delta.z * speed);
    }
    applySwimMotion(player.velocity, desired, dt);
    if (player.velocity.lengthSq() > 0.05) {
      player.heading = Math.atan2(player.velocity.x, player.velocity.z);
    }
    this.applyPlayerMotion(player, dt);
  }

  // ── AI(三腦慣例:持球腦/接應腦/防守腦+守門員) ──

  isUserControlled(player) {
    return (
      (player.team === "home" && this.selected.home === player.id) ||
      (this.modeId === "duel2p" && player.team === "away" && this.selected.away === player.id)
    );
  }

  updateAI(dt) {
    const owner = this.getBallOwner();
    const preset = this.preset;

    if (!owner) {
      // 散球:每隊只派最近 2 人追,其餘散開站位(全員追球會互鎖成一團——籃球CO教訓)
      const chasers = new Set();
      for (const team of ["home", "away"]) {
        const sorted = this.getTeamPlayers(team, { includeGK: false })
          .filter((p) => !this.isUserControlled(p))
          .sort((a, b) => distXZ(a.position, this.ball.position) - distXZ(b.position, this.ball.position));
        for (const p of sorted.slice(0, 2)) chasers.add(p.id);
      }
      const passTarget = this.ball.passTargetId ? this.getPlayerById(this.ball.passTargetId) : null;
      for (const p of this.players) {
        if (p.isGK || this.isUserControlled(p)) continue;
        const aiSpeed = p.team === "away" && this.modeId === "vsai" ? preset.aiMove : 0.92;
        if (passTarget && p.id === passTarget.id) {
          this.movePlayerTo(p, this.ball.position, dt, aiSpeed * 1.05); // 游向來球接應
        } else if (chasers.has(p.id)) {
          this.movePlayerTo(p, this.ball.position, dt, aiSpeed * 1.05);
        } else {
          this.moveToFormationSpot(p, dt, aiSpeed * 0.8);
        }
      }
      return;
    }

    for (const p of this.players) {
      if (p.isGK || this.isUserControlled(p)) continue;
      const aiSpeed = p.team === "away" && this.modeId === "vsai" ? preset.aiMove : 0.92;
      if (p.id === owner.id) {
        this.aiOwnerBrain(p, dt, aiSpeed);
      } else if (p.team === owner.team) {
        this.aiSupportRun(p, owner, dt, aiSpeed);
      } else {
        this.aiDefense(p, owner, dt, aiSpeed);
      }
    }
  }

  moveToFormationSpot(player, dt, speedMul) {
    const d = this.attackDir(player.team);
    const target = new THREE.Vector3(
      clamp(this.ball.position.x - d * 3.5, -HALF_LEN + 2.5, HALF_LEN - 2.5),
      0,
      clamp(this.laneZ(player.roleIndex, this.teamSize), -HALF_WID + 1.5, HALF_WID - 1.5),
    );
    this.movePlayerTo(player, target, dt, speedMul);
  }

  aiOwnerBrain(player, dt, aiSpeed) {
    const preset = this.preset;
    const d = this.attackDir(player.team);
    const goal = new THREE.Vector3(d * HALF_LEN, 0, 0);
    const distGoal = distXZ(player.position, goal);
    const nearestOpp = this.nearestOpponentDist(player);

    player.decisionTimer -= dt;
    if (player.decisionTimer <= 0) {
      player.decisionTimer = rand(0.35, 0.7) / Math.max(0.4, aiSpeed);
      const shootUrge = preset.aiShoot * 0.5 + (nearestOpp < 1.4 ? 0.18 : 0) + (distGoal < 6 ? 0.25 : 0);
      if (distGoal < 10.5 && Math.random() < shootUrge) {
        // AI 射門:瞄角落,誤差依準度(準度低=容易射偏出外)
        const aimZ = (Math.random() < 0.5 ? -1 : 1) * (FIELD.GOAL_WIDTH / 2 - 0.45) + randSigned((1 - preset.aiShoot) * 1.8);
        const dx = goal.x - player.position.x;
        const dz = aimZ - player.position.z;
        player.heading = Math.atan2(dx, dz); // heading 慣例:atan2(dx, dz)
        this.shootBall(player, rand(0.55, 0.95));
        return;
      }
      if (nearestOpp < 1.3 && Math.random() < 0.6) {
        const mate = this.bestSupportTeammate(player);
        if (mate) {
          this.passBall(player, mate);
          return;
        }
      }
    }

    // 帶球推進:朝球門,受壓時橫向擺脫
    const target = new THREE.Vector3(
      goal.x - d * 1.2,
      0,
      clamp(player.position.z * 0.7 + Math.sin(this.time * 1.7 + player.roleIndex) * 1.8, -HALF_WID + 2, HALF_WID - 2),
    );
    this.movePlayerTo(player, target, dt, aiSpeed * 0.95);
    if (player.velocity.lengthSq() > 0.05) {
      player.heading = Math.atan2(player.velocity.x, player.velocity.z);
    }
  }

  bestSupportTeammate(passer) {
    const d = this.attackDir(passer.team);
    let best = null;
    let bestScore = -999;
    for (const mate of this.getTeamPlayers(passer.team, { includeGK: false })) {
      if (mate.id === passer.id) continue;
      const open = this.nearestOpponentDist(mate);
      const forward = (mate.position.x - passer.position.x) * d * 0.25;
      const score = Math.min(open, 5) + forward - distXZ(mate.position, passer.position) * 0.08;
      if (score > bestScore) {
        bestScore = score;
        best = mate;
      }
    }
    return best;
  }

  nearestOpponentDist(player) {
    let min = 99;
    for (const p of this.players) {
      if (p.team === player.team) continue;
      min = Math.min(min, distXZ(p.position, player.position));
    }
    return min;
  }

  aiSupportRun(player, owner, dt, aiSpeed) {
    // 隊友游位接應:比持球者更靠近進攻方向、拉開走廊
    const d = this.attackDir(player.team);
    const target = new THREE.Vector3(
      clamp(owner.position.x + d * (2.8 + (player.roleIndex % 3) * 1.6), -HALF_LEN + 2, HALF_LEN - 2),
      0,
      clamp(this.laneZ(player.roleIndex, this.teamSize) + Math.sin(this.time * 1.3 + player.roleIndex * 2) * 1.1, -HALF_WID + 1.5, HALF_WID - 1.5),
    );
    this.movePlayerTo(player, target, dt, aiSpeed);
  }

  aiDefense(player, owner, dt, aiSpeed) {
    function toGoalOf(goalPos, from, dist) {
      const v = goalPos.clone().sub(from).setY(0);
      if (v.lengthSq() < 0.01) v.set(1, 0, 0);
      v.normalize();
      return from.clone().addScaledVector(v, dist).setY(0);
    }
    // 回防:站在球與自家球門之間;最近的人上前壓迫
    const d = this.attackDir(player.team);
    const ownGoal = new THREE.Vector3(-d * HALF_LEN, 0, 0);
    const defenders = this.getTeamPlayers(player.team, { includeGK: false })
      .filter((p) => !this.isUserControlled(p))
      .sort((a, b) => distXZ(a.position, owner.position) - distXZ(b.position, owner.position));
    const isPresser = defenders[0] && defenders[0].id === player.id;

    if (isPresser) {
      // 留距壓迫(07-11 慣例:不把持球者本人當目標衝進身體推擠)
      const guard = clamp(2.6 - 1.3 * this.preset.aiMove, 1.1, 2.3);
      const back = toGoalOf(ownGoal, owner.position, guard);
      this.movePlayerTo(player, back, dt, aiSpeed * 1.02);
      // AI 也會伸手斷球(機率制,吃難度;水中對抗)
      if (this.modeId === "vsai" && player.team === "away" && player.stealCd <= 0 &&
          distXZ(player.position, owner.position) < STEAL_DIST + 0.5) {
        player.stealCd = rand(1.0, 1.8);
        player.strokeT = 0.3;
        this.splash.spawn(player.position.x, player.position.z, 0.5, this.time);
        if (Math.random() < this.preset.steal * 0.5) {
          const victim = owner;
          this.gainPossession(player);
          const push = victim.position.clone().sub(player.position).setY(0);
          if (push.lengthSq() > 0.01) victim.velocity.addScaledVector(push.normalize(), 1.8);
          victim.cooldown = 0.9;
          this.message = "白帽隊伸手把球撈走了!";
          this.emitEvent("steal", { team: player.team });
        }
      }
      return;
    }
    const toGoal = ownGoal.clone().sub(owner.position).setY(0);
    if (toGoal.lengthSq() > 0.01) toGoal.normalize();
    const target = owner.position.clone()
      .addScaledVector(toGoal, 2.5 + (player.roleIndex % 2) * 1.6)
      .setY(0);
    target.z = clamp(target.z + this.laneZ(player.roleIndex, this.teamSize) * 0.4, -HALF_WID + 1, HALF_WID - 1);
    target.x = clamp(target.x, -HALF_LEN + 1.6, HALF_LEN - 1.6);
    this.movePlayerTo(player, target, dt, aiSpeed * 0.95);
  }

  updateGoalkeepers(dt) {
    for (const team of ["home", "away"]) {
      const gk = this.getPlayerById(`${team}-gk`);
      if (!gk) continue;
      const d = this.attackDir(team);
      const homeX = -d * (HALF_LEN - 0.8);
      const preset = this.preset;
      const gkSpeed = this.modeId === "duel2p" ? 0.8 : team === "away" ? preset.gkSpeed : 0.85;

      if (this.ball.ownerId === gk.id) {
        // 守門員拿球:短暫持球後開給最近隊友
        gk.holdT += dt;
        this.movePlayerTo(gk, new THREE.Vector3(homeX + d * 1.2, 0, 0), dt, 0.7);
        if (gk.holdT > 0.9 && this.phase === "play") {
          const mate = this.bestSupportTeammate(gk) || this.nearestTeammate(gk);
          if (mate) this.passBall(gk, mate);
        }
        continue;
      }

      const pending = this.ball.pendingShot;
      if (pending && pending.gkId === gk.id) {
        // 撲救演出:朝命運落點(或錯邊)橫游
        const targetZ = gk.diveTargetZ ?? 0;
        this.movePlayerTo(gk, new THREE.Vector3(homeX, 0, targetZ), dt, gkSpeed * 3.2);
        gk.heading = Math.atan2(this.ball.position.x - gk.position.x, this.ball.position.z - gk.position.z);
        continue;
      }

      // 平時:沿門線橫游盯球
      const targetZ = clamp(this.ball.position.z * 0.5, -(FIELD.GOAL_WIDTH / 2 - 0.3), FIELD.GOAL_WIDTH / 2 - 0.3);
      this.movePlayerTo(gk, new THREE.Vector3(homeX, 0, targetZ), dt, gkSpeed);
      gk.heading = Math.atan2(this.ball.position.x - gk.position.x, this.ball.position.z - gk.position.z);
    }
  }

  // 貼身斷球判定(機率制,絕不可「貼近=必斷」——否則帶球玩法直接死)
  updateSteals(dt) {
    const owner = this.getBallOwner();
    if (!owner || this.phase !== "play") return;
    const preset = this.preset;
    for (const p of this.players) {
      if (p.team === owner.team || p.isGK || p.cooldown > 0) continue;
      if (distXZ(p.position, owner.position) > STEAL_DIST) continue;
      let ratePerSec;
      if (this.modeId === "vsai" && p.team === "away") {
        ratePerSec = preset.steal * 0.8;
      } else if (this.isUserControlled(p)) {
        ratePerSec = 1.35; // 玩家自己貼身搶,成功率高一點(兒童友善)
      } else {
        ratePerSec = 0.7;
      }
      if (Math.random() < ratePerSec * dt) {
        const victim = owner;
        this.gainPossession(p);
        const push = victim.position.clone().sub(p.position).setY(0);
        if (push.lengthSq() > 0.01) victim.velocity.addScaledVector(push.normalize(), 1.8);
        victim.cooldown = 0.9;
        p.cooldown = 0.5;
        p.strokeT = 0.3;
        this.splash.spawn(p.position.x, p.position.z, 0.6, this.time);
        this.message = p.team === "home" ? "藍帽隊貼身把球搶下!" : "白帽隊把球搶走了!";
        this.emitEvent("steal", { team: p.team });
        return;
      }
      p.cooldown = 0.18; // 每次判定間隔,避免每幀狂擲
    }
  }

  separatePlayers(dt) {
    for (let i = 0; i < this.players.length; i++) {
      for (let j = i + 1; j < this.players.length; j++) {
        const a = this.players[i];
        const b = this.players[j];
        const dx = b.position.x - a.position.x;
        const dz = b.position.z - a.position.z;
        const dist = Math.hypot(dx, dz);
        if (dist > 0.001 && dist < 0.72) {
          const push = (0.72 - dist) / dist;
          // 玩家控制的人少吃推力(07-11 卡角落 bug):AI 讓開,人不被擠死
          const aUser = this.isUserControlled(a);
          const bUser = this.isUserControlled(b);
          const aShare = aUser && !bUser ? 0.15 : bUser && !aUser ? 0.85 : 0.5;
          a.position.x -= dx * push * aShare;
          a.position.z -= dz * push * aShare;
          b.position.x += dx * push * (1 - aShare);
          b.position.z += dz * push * (1 - aShare);
        }
      }
    }
  }

  // ── 球 ──

  updateBallStick() {
    const owner = this.getBallOwner();
    if (!owner) return;
    const front = new THREE.Vector3(Math.sin(owner.heading), 0, Math.cos(owner.heading));
    this.ball.position.copy(owner.position).addScaledVector(front, DRIBBLE_OFFSET);
    // 帶球:球漂在面前水面上(真水球運球)
    this.ball.position.y = waterHeightAt(this.ball.position.x, this.ball.position.z, this.time) + BALL_FLOAT;
  }

  updateBall(dt) {
    const owner = this.getBallOwner();
    if (owner) {
      this.updateBallStick();
      return;
    }

    // 自由球:空中=拋物線;落水=漂浮(★水地基:球在水面漂浮)
    const v = this.ball.velocity;
    const waveY = waterHeightAt(this.ball.position.x, this.ball.position.z, this.time);
    if (!this.ball.inWater) {
      v.y -= GRAVITY * dt;
      this.ball.position.addScaledVector(v, dt);
      if (this.ball.position.y < waveY + BALL_FLOAT && v.y < 0) {
        // ★入水:濺水花+速度大幅衰減,改為漂浮模式
        this.ball.inWater = true;
        this.ball.position.y = waveY + BALL_FLOAT;
        this.splash.spawn(this.ball.position.x, this.ball.position.z, clamp(v.length() / 9, 0.25, 1), this.time);
        v.y = 0;
        v.x *= 0.42;
        v.z *= 0.42;
        this.emitEvent("bounce", {});
      }
    } else {
      // 水面漂浮:水阻減速+黏在浪上
      const drag = Math.max(0, 1 - 1.4 * dt);
      v.x *= drag;
      v.z *= drag;
      v.y = 0;
      this.ball.position.x += v.x * dt;
      this.ball.position.z += v.z * dt;
      this.ball.position.y = waveY + BALL_FLOAT;
    }

    const speed = v.length();

    // 傳球攔截:機率制(絕不可站在路徑上=必斷)
    if (this.ball.passTargetId) {
      const passTeam = this.teamOf(this.ball.passerId || this.ball.passTargetId);
      for (const p of this.players) {
        if (p.team === passTeam || p.isGK) continue;
        if (this.ball.interceptTried.has(p.id)) continue;
        if (distXZ(p.position, this.ball.position) > 0.8 || this.ball.position.y > 1.3) continue;
        this.ball.interceptTried.add(p.id);
        const chance = this.modeId === "vsai" && p.team === "away" ? this.preset.steal * 0.45 : 0.32;
        if (Math.random() < chance) {
          this.gainPossession(p);
          p.strokeT = 0.3;
          this.splash.spawn(p.position.x, p.position.z, 0.5, this.time);
          this.message = "傳球被半空攔截!";
          this.emitEvent("steal", { team: p.team, intercept: true });
          return;
        }
      }
      if (speed < 1.6 || this.ball.freeTimer > 1.6) {
        this.ball.passTargetId = null; // 傳球結束,恢復自由球
      }
    }

    // 守門員撲救(命運=save 時,球靠近門線就成立;判定=畫面)
    const pending = this.ball.pendingShot;
    if (pending) {
      const gk = this.getPlayerById(pending.gkId);
      if (pending.save && gk) {
        const planeX = pending.end * HALF_LEN;
        const closeToPlane = Math.abs(this.ball.position.x - planeX) < 1.3;
        const nearGk = distXZ(gk.position, this.ball.position) < 1.2;
        if ((closeToPlane || nearGk) && v.x * pending.end > 0) {
          // 撲到了:球被拍出+大水花
          v.x = -v.x * 0.3;
          v.z = randSigned(3);
          v.y = Math.max(v.y, 1.6);
          this.ball.inWater = false;
          this.ball.pendingShot = null;
          this.ball.passerId = null;
          this.ball.lastTouchTeam = gk.team;
          gk.diveT = 0.9;
          this.splash.spawn(gk.position.x, gk.position.z, 1, this.time);
          this.message = "守門員飛身把球拍出!";
          this.emitEvent("save", { team: gk.team });
        }
      }
    }

    // 進球/出界
    const pos = this.ball.position;
    if (Math.abs(pos.x) > HALF_LEN) {
      const end = pos.x > 0 ? 1 : -1;
      const scoringTeam = end === 1 ? "home" : "away"; // 藍帽攻 +x、白帽攻 -x
      if (isGoal(pos, end)) {
        this.handleGoal(scoringTeam, end);
        return;
      }
      if (Math.abs(pos.x) > HALF_LEN + 0.6) {
        this.handleGoalLineOut(end);
        return;
      }
    }
    if (Math.abs(pos.z) > HALF_WID + 0.3) {
      this.handleThrowIn();
      return;
    }

    // 撿球(球太快接不住;傳球自接防呆)
    if (speed < PICKUP_MAX_SPEED && pos.y < 1.25) {
      let nearest = null;
      let nearestDist = 99;
      for (const p of this.players) {
        const reach = PICKUP_DIST + (p.isGK ? 0.35 : 0);
        const dist = distXZ(p.position, pos);
        if (dist > reach) continue;
        if (!canCatchBall(this.ball, p.id)) continue;
        // 傳球飛行中,對手不能用「撿球」白撿——要走上面的機率攔截
        if (this.ball.passTargetId && p.team !== this.teamOf(this.ball.passTargetId)) continue;
        if (this.ball.pendingShot && this.ball.pendingShot.save && p.id !== this.ball.pendingShot.gkId) continue;
        if (dist < nearestDist) {
          nearest = p;
          nearestDist = dist;
        }
      }
      if (nearest) this.gainPossession(nearest);
    }
  }

  handleGoal(team, end) {
    this.score[team] += 1;
    this.phase = "goal";
    this.goalTimer = 2.6;
    this.pendingKickoffTeam = team === "home" ? "away" : "home"; // 被進球方發球
    this.netShake[end] = 1;
    this.cameraShake = 0.4;
    this.ball.velocity.multiplyScalar(0.15);
    this.ball.inWater = true;
    this.ball.pendingShot = null;
    this.ball.passTargetId = null;
    this.ball.passerId = null;
    // 慶祝水花:進球隊全員拍水(水地基④)
    for (const p of this.getTeamPlayers(team)) {
      this.splash.spawn(p.position.x, p.position.z, 0.8, this.time);
    }
    this.message = team === "home" ? "GOAL!藍帽隊進球!" : "GOAL!白帽隊進球!";
    this.emitEvent("goal", {
      team,
      homeScore: this.score.home,
      awayScore: this.score.away,
    });
    this.pushHud();
  }

  handleGoalLineOut(end) {
    // 底線出界簡化=守方守門員發球
    const defendTeam = end === 1 ? "away" : "home";
    const gk = this.getPlayerById(`${defendTeam}-gk`);
    if (!gk) return;
    const d = this.attackDir(defendTeam);
    gk.position.set(-d * (HALF_LEN - 1.4), 0, clamp(this.ball.position.z * 0.4, -2.5, 2.5));
    this.gainPossession(gk);
    gk.holdT = -0.4;
    this.phase = "deadball";
    this.deadTimer = 0.9;
    this.message = defendTeam === "home" ? "球出底線——藍帽隊守門員發球。" : "球出底線——白帽隊守門員發球。";
    this.emitEvent("goalkick", { team: defendTeam });
  }

  handleThrowIn() {
    // 出水道繩:對方(非最後觸球隊)最近球員拿球
    const throwTeam = this.ball.lastTouchTeam === "home" ? "away" : "home";
    const spot = new THREE.Vector3(
      clamp(this.ball.position.x, -HALF_LEN + 1, HALF_LEN - 1),
      0,
      (this.ball.position.z > 0 ? 1 : -1) * (HALF_WID - 0.4),
    );
    const fielders = this.getTeamPlayers(throwTeam, { includeGK: false })
      .sort((a, b) => distXZ(a.position, spot) - distXZ(b.position, spot));
    const thrower = fielders[0];
    if (!thrower) return;
    thrower.position.copy(spot);
    thrower.velocity.set(0, 0, 0);
    this.ball.position.copy(spot);
    this.gainPossession(thrower);
    this.phase = "deadball";
    this.deadTimer = 0.9;
    this.message = throwTeam === "home" ? "球出水道繩——藍帽隊發球。" : "球出水道繩——白帽隊發球。";
    this.emitEvent("throwin", { team: throwTeam });
  }

  // 終場(計時賽制):比分高者勝;平手=握手言和(溫柔收尾,沒有羞辱)
  endMatch() {
    this.phase = "done";
    const { home, away } = this.score;
    const winner = home > away ? "home" : away > home ? "away" : "tie";
    let title;
    let text;
    if (winner === "tie") {
      title = "握手言和!🤝";
      text = `終場 ${home}:${away}——勢均力敵的好比賽!兩隊在水裡都拼盡了全力,互相行禮致意!`;
    } else if (this.modeId === "duel2p") {
      title = winner === "home" ? "P1 藍帽隊獲勝!🤽" : "P2 白帽隊獲勝!🤽";
      text = `終場 ${home}:${away}。兩位都游得超精彩,握手行禮,再來一場!`;
    } else if (winner === "home") {
      title = "你贏了!🤽";
      text = `終場 ${home}:${away}——漂亮的游泳與射門,你是今晚的水中之星!`;
    } else {
      title = "阿福險勝!";
      text = `終場 ${home}:${away}。差一點點!你的水感越來越好了,再挑戰一次一定行!`;
    }
    this.winner = winner;
    this.message = "終場哨響——兩隊互相行禮!";
    this.emitEvent("match-end", { winner, title, text, homeScore: home, awayScore: away });
    this.pushHud();
  }

  // ── HUD ──

  pushHud() {
    if (!this.onHud) return;
    const meter = this.meters.home.active ? this.meters.home : this.meters.away;
    this.onHud({
      phase: this.phase,
      modeId: this.modeId,
      modeLabel: GAME_MODES[this.modeId].label,
      homeScore: this.score.home,
      awayScore: this.score.away,
      timeLeft: this.timeLeft,
      matchMinutes: this.matchMinutes,
      message: this.message,
      meterActive: meter.active,
      meterValue: meter.value,
      meterTeam: this.meters.home.active ? "home" : "away",
      cameraView: this.cameraView,
    });
  }

  // ── 呈現 ──

  renderFrame(dt) {
    // ★水面+水道繩+水花:每幀跟著同一片浪(判定=畫面)
    if (this.water) this.water.update(this.time);
    if (this.laneRopes) for (const rope of this.laneRopes) rope.update(this.time);
    if (this.splash) this.splash.update(dt, this.time);

    // ★前排觀眾歡呼人浪(舉手放下+左右看+微踮,相位錯開此起彼落)
    if (this.crowdFigures) animateCrowdCheer(this.crowdFigures, this.time);

    if (this.aimArrows) {
      for (const team of ["home", "away"]) {
        const arrow = this.aimArrows[team];
        const meter = this.meters[team];
        const player = this.controlledPlayer(team);
        const show = meter.active && player && this.ball.ownerId === player.id;
        arrow.visible = !!show;
        if (show) {
          arrow.position.set(player.position.x, 0, player.position.z);
          arrow.rotation.y = player.heading;
          arrow.scale.set(1, 1, 0.55 + 0.75 * meter.value);
        }
      }
    }

    // 泳者動畫(★水地基①:浮力 bobbing+身體沉一半+划水)
    const owner = this.getBallOwner();
    for (const p of this.players) {
      const vis = p.visuals;
      // 浮力:黏在浪上+個人踩水浮動;sink=只露上半身
      applyBuoyancy(vis.group, p.position.x, p.position.z, this.time, {
        phase: p.animPhase,
        sink: SWIM.sink,
        bobAmp: p.isGK ? SWIM.bobAmp * 0.7 : SWIM.bobAmp,
      });
      vis.group.position.x = p.position.x;
      vis.group.position.z = p.position.z;
      vis.group.rotation.y = p.heading;

      const speed = Math.hypot(p.velocity.x, p.velocity.z);
      const swimK = clamp(speed / BASE_SWIM_SPEED, 0, 1.3);
      p.animPhase += dt * (2 + speed * 2.6);

      // 游得快=身體前傾入泳姿;慢=直立踩水
      vis.group.rotation.x += swimK * 0.62;

      // 手臂:快游=自由式輪臂;慢=水面小划手;出手/搶球=單臂高舉
      if (p.strokeT > 0) {
        const k = p.strokeT / 0.36;
        vis.armR.rotation.x = -Math.PI * (0.6 + 0.35 * k);
        vis.armL.rotation.x = Math.sin(p.animPhase) * 0.3;
      } else if (swimK > 0.25) {
        vis.armL.rotation.x = p.animPhase % (Math.PI * 2);
        vis.armR.rotation.x = (p.animPhase + Math.PI) % (Math.PI * 2);
      } else {
        vis.armL.rotation.x = Math.sin(p.animPhase) * 0.35 - 0.2;
        vis.armR.rotation.x = -Math.sin(p.animPhase) * 0.35 - 0.2;
      }
      // 腿:打水(小幅快速)
      const kick = Math.sin(p.animPhase * 2.4) * (0.25 + swimK * 0.4);
      vis.legL.rotation.x = kick;
      vis.legR.rotation.x = -kick;

      // ★idle 生動:偶爾平滑轉頭看一下+微笑放大(各角色 phase/period 錯開);
      //   出手/撲救/終場行禮時不搶戲——頭與笑弧平滑回正(lerp,不瞬跳)
      const idleBusy = p.strokeT > 0 || (p.isGK && p.diveT > 0) || this.phase === "done";
      if (!idleBusy) {
        animateIdleHead(vis.headGroup, vis.smile, this.time, {
          phase: p.glancePhase, period: p.glancePeriod,
        });
      } else if (vis.headGroup) {
        vis.headGroup.rotation.y += (0 - vis.headGroup.rotation.y) * 0.15;
        if (vis.smile) {
          vis.smile.scale.x += (1 - vis.smile.scale.x) * 0.15;
          vis.smile.scale.y += (1 - vis.smile.scale.y) * 0.15;
        }
      }

      // 守門員撲救:側倒+高舉雙臂+撐出水面
      if (p.diveT > 0 && p.isGK) {
        vis.group.rotation.z += (p.diveSide || 1) * -0.85 * Math.min(1, p.diveT * 2.2);
        vis.armL.rotation.x = -Math.PI * 0.85;
        vis.armR.rotation.x = -Math.PI * 0.85;
        vis.group.position.y += 0.18;
      }

      if (this.phase === "goal") {
        const celebrating = this.pendingKickoffTeam !== p.team; // 進球隊=非發球隊
        if (celebrating) {
          vis.group.position.y += Math.abs(Math.sin(this.time * 8 + p.roleIndex)) * 0.3;
          vis.armL.rotation.x = Math.PI * 0.9;
          vis.armR.rotation.x = Math.PI * 0.9;
        }
      }

      // 終場行禮(溫柔收尾):全員面向觀眾席,點頭+揮手致意
      if (this.phase === "done") {
        vis.group.rotation.x = Math.sin(this.time * 2.2) * 0.12 + 0.1;
        vis.group.rotation.y = 0; // 面向 +z(預設鏡頭側)
        vis.armR.rotation.x = -Math.PI * 0.85 + Math.sin(this.time * 4) * 0.25;
        vis.armL.rotation.x = 0.2;
        vis.legL.rotation.x = Math.sin(this.time * 3 + p.roleIndex) * 0.2;
        vis.legR.rotation.x = -Math.sin(this.time * 3 + p.roleIndex) * 0.2;
      }

      vis.selRing.visible =
        this.phase !== "menu" &&
        ((p.team === "home" && this.selected.home === p.id) ||
          (this.modeId === "duel2p" && p.team === "away" && this.selected.away === p.id));
      vis.possRing.visible = owner ? owner.id === p.id : false;
      // 圈圈貼水面(從身體 group 的 y 反算回水面高度)
      const ringY = waterHeightAt(p.position.x, p.position.z, this.time) + 0.06 - vis.group.position.y;
      vis.selRing.position.y = ringY;
      vis.possRing.position.y = ringY - 0.01;
    }

    // 球
    if (this.ball.mesh) {
      this.ball.mesh.position.copy(this.ball.position);
      const sp = Math.hypot(this.ball.velocity.x, this.ball.velocity.z);
      const ownerSp = owner ? Math.hypot(owner.velocity.x, owner.velocity.z) : 0;
      this.ball.mesh.rotation.x += dt * (sp + ownerSp) * 2;
      this.ball.mesh.rotation.z += dt * (sp + ownerSp) * 0.5;
    }

    // 球門隨浪輕晃(浮動球門)+球網晃動
    for (const end of [1, -1]) {
      const key = String(end);
      const g = this.goalGroups[end];
      if (g) {
        g.position.y = waterHeightAt(end * HALF_LEN, 0, this.time) * 0.7;
        g.rotation.x = Math.sin(this.time * 1.1 + end) * 0.015;
      }
      if (this.netShake[key] > 0) {
        this.netShake[key] = Math.max(0, this.netShake[key] - dt * 0.8);
        const net = this.goalNets[end];
        if (net) {
          const s = this.netShake[key];
          net.rotation.y = Math.sin(this.time * 22) * 0.08 * s;
          net.scale.x = 1 + Math.sin(this.time * 18) * 0.12 * s;
        }
      } else if (this.goalNets[end]) {
        this.goalNets[end].rotation.y = 0;
        this.goalNets[end].scale.x = 1;
      }
    }

    // 攝影機:斜俯視跟球 lerp;V 鍵五檔
    const focusTarget = new THREE.Vector3(
      clamp(this.ball.position.x, -HALF_LEN + 4, HALF_LEN - 4),
      0,
      clamp(this.ball.position.z, -HALF_WID + 2, HALF_WID - 2),
    );
    const k = 1 - Math.exp(-dt * 2.6);
    this._camFocus.lerp(focusTarget, k);
    const offsets = [
      new THREE.Vector3(0, 10.5, 13),  // 斜俯視
      new THREE.Vector3(0, 10.5, -13), // 180° 對面
      new THREE.Vector3(0, 23, 4),     // 高空俯瞰
      new THREE.Vector3(-14, 9.5, 0),  // 左門後
      new THREE.Vector3(14, 9.5, 0),   // 右門後
    ];
    const targetPos = this._camFocus.clone().add(offsets[this.cameraView]);
    this._camPos.lerp(targetPos, k);
    this._camLook.lerp(this._camFocus, k);

    if (this.cameraShake > 0) this.cameraShake = Math.max(0, this.cameraShake - dt * 0.6);
    const shake = this.cameraShake;
    this.camera.position.set(
      this._camPos.x + randSigned(shake) * 0.6,
      this._camPos.y + randSigned(shake) * 0.4,
      this._camPos.z + randSigned(shake) * 0.6,
    );
    this.camera.lookAt(this._camLook);
    this.renderer.render(this.scene, this.camera);
  }

  resize() {
    const width = this.canvas.clientWidth || window.innerWidth;
    const height = this.canvas.clientHeight || window.innerHeight;
    this.renderer.setSize(width, height, false);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
  }
}
