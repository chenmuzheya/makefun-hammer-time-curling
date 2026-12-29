// Hammer Time Curling — canvas front end: rendering, input, HUD and sound.
// All rules and physics live in engine.js; this file only presents them.
import {
  SHEET, STONES_PER_END, ENDS_IN_MATCH, makeRng, newStone, stepPhysics,
  anyMoving, applyHogRule, scoreEnd, simulateShot, planAiShot, speedForDistance, distToTee,
} from './engine.js';
import { stageShot } from './shots.js';

const canvas = document.getElementById('game');
const ctx = canvas.getContext('2d');
const statusEl = document.getElementById('status');
const params = new URLSearchParams(location.search);
const shotName = params.get('shot');
const rng = makeRng(Number(params.get('seed')) || (Date.now() % 100000));

const TEAM = [
  { name: 'YOU', color: '#e23b3b', dark: '#8f1d1d', handle: '#ff5a4e' },
  { name: 'CPU', color: '#f2b705', dark: '#9a7303', handle: '#ffd23e' },
];
const DIFFS = ['Rookie', 'Club', 'Champion'];

// ---- view transform: world metres -> canvas pixels (recomputed on resize) ----
let W = 1280, H = 800, scale = 60, ox = 0, oy = 0;
function resize() {
  W = canvas.width = window.innerWidth;
  H = canvas.height = window.innerHeight;
  scale = Math.min((W - 70) / 18.6, (H - 215) / 6.4);
  ox = (W - 18.6 * scale) / 2 + 0.9 * scale;
  oy = H / 2 + 18;
}
window.addEventListener('resize', resize);
resize();
const px = (x) => ox + x * scale;
const py = (y) => oy + y * scale;

// ---- game state ----
const G = {
  screen: 'title', // title | play | endBanner | matchOver
  difficulty: 1,
  end: 1, hammer: 1, // CPU starts with hammer, player throws first
  scores: [[], []], // per-end points
  stones: [], thrown: [0, 0], turn: 0,
  phase: 'aim', // aim | charging | sliding | aiWait | scoring
  aimAngle: 0, spin: 0.7, power: 0, chargeDir: 1,
  delivered: null, sweeping: false, sweepTrail: [], particles: [],
  message: '', banner: null, aiTimer: 0, slideTime: 0, lastShotLabel: '',
  mouse: { x: W * 0.75, y: H / 2, down: false },
  muted: false, time: 0, countingFlash: [],
};
function totalScore(t) { return G.scores[t].reduce((a, b) => a + b, 0); }
function say(msg) { G.message = msg; statusEl.textContent = msg; }

function startMatch() {
  G.scores = [[], []];
  G.end = 1;
  G.hammer = 1;
  startEnd();
  G.screen = 'play';
}
function startEnd() {
  G.stones = [];
  G.thrown = [0, 0];
  G.turn = 1 - G.hammer;
  G.phase = 'aim';
  G.delivered = null;
  G.sweepTrail = [];
  G.countingFlash = [];
  say(`End ${G.end} — ${TEAM[G.hammer].name === 'YOU' ? 'you have' : 'CPU has'} the hammer.`);
  maybeAiTurn();
}
function currentTeam() { return G.turn; }
function stonesLeft(t) { return STONES_PER_END - G.thrown[t]; }

function deliver(team, angle, speed, spin, label) {
  const stone = newStone(team, SHEET.hackX, 0);
  stone.vx = Math.cos(angle) * speed;
  stone.vy = Math.sin(angle) * speed;
  stone.spin = spin;
  stone.delivered = true;
  G.stones.push(stone);
  G.delivered = stone;
  G.thrown[team]++;
  G.phase = 'sliding';
  G.slideTime = 0;
  G.sweeping = false;
  G.lastShotLabel = label || '';
  audio.rumbleStart();
}
function maybeAiTurn() {
  if (G.screen === 'play' && G.phase === 'aim' && G.turn === 1) {
    G.phase = 'aiWait';
    G.aiTimer = 0.9;
    say('CPU skip is reading the ice…');
  }
}
function finishDelivery() {
  audio.rumbleStop();
  const hogged = applyHogRule(G.delivered);
  if (hogged) say('Hogged! The stone never crossed the hog line — removed.');
  G.sweeping = false;
  const totalThrown = G.thrown[0] + G.thrown[1];
  if (totalThrown >= STONES_PER_END * 2) { finishEnd(); return; }
  G.turn = 1 - G.turn;
  G.phase = 'aim';
  G.power = 0;
  if (!hogged) {
    const res = scoreEnd(G.stones);
    say(res.team === null ? 'House is empty. Next stone.'
      : `${TEAM[res.team].name} sitting ${res.points}. ${G.turn === 0 ? 'Your stone.' : 'CPU to throw.'}`);
  }
  maybeAiTurn();
}
function finishEnd() {
  const res = scoreEnd(G.stones);
  G.scores[0].push(res.team === 0 ? res.points : 0);
  G.scores[1].push(res.team === 1 ? res.points : 0);
  G.countingFlash = res.counting;
  if (res.team !== null) G.hammer = 1 - res.team; // blank end: hammer stays
  const lastEnd = G.end >= ENDS_IN_MATCH && totalScore(0) !== totalScore(1);
  G.banner = {
    title: res.team === null ? 'Blank end — no score'
      : `${TEAM[res.team].name === 'YOU' ? 'You score' : 'CPU scores'} ${res.points}!`,
    sub: `End ${G.end} of ${ENDS_IN_MATCH} · You ${totalScore(0)} — ${totalScore(1)} CPU`
      + (lastEnd ? '' : ` · Hammer: ${TEAM[G.hammer].name}`),
    lastEnd,
  };
  G.screen = 'endBanner';
  if (res.team === 0) audio.chime(true); else if (res.team === 1) audio.chime(false);
  say(G.banner.title);
}
function advanceAfterBanner() {
  if (G.banner && G.banner.lastEnd) {
    G.screen = 'matchOver';
    say(totalScore(0) > totalScore(1) ? 'You win the match!' : 'CPU wins the match.');
  } else {
    if (G.end >= ENDS_IN_MATCH) say('Tied — extra end!');
    G.end++;
    G.screen = 'play';
    startEnd();
  }
  G.banner = null;
}

// ---- audio: everything synthesized, no assets ----
const audio = (() => {
  let ac = null, rumbleGain = null, sweepGain = null;
  function ensure() {
    if (ac || shotName) return;
    try {
      ac = new (window.AudioContext || window.webkitAudioContext)();
      const noise = ac.createBuffer(1, ac.sampleRate * 2, ac.sampleRate);
      const data = noise.getChannelData(0);
      for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
      const mk = (type, freq, q) => {
        const src = ac.createBufferSource(); src.buffer = noise; src.loop = true;
        const f = ac.createBiquadFilter(); f.type = type; f.frequency.value = freq; f.Q.value = q;
        const g = ac.createGain(); g.gain.value = 0;
        src.connect(f).connect(g).connect(ac.destination); src.start();
        return g;
      };
      rumbleGain = mk('lowpass', 220, 0.6);
      sweepGain = mk('bandpass', 2600, 0.8);
    } catch { ac = null; }
  }
  const set = (g, v) => { if (g && ac) g.gain.setTargetAtTime(G.muted ? 0 : v, ac.currentTime, 0.06); };
  return {
    ensure,
    rumbleStart() { ensure(); },
    rumbleLevel(v) { set(rumbleGain, Math.min(0.22, v * 0.05)); },
    rumbleStop() { set(rumbleGain, 0); set(sweepGain, 0); },
    sweepLevel(on) { set(sweepGain, on ? 0.05 : 0); },
    clack(strength) {
      if (!ac || G.muted) return;
      const t = ac.currentTime;
      const o = ac.createOscillator(); o.type = 'sine';
      o.frequency.setValueAtTime(1900, t);
      o.frequency.exponentialRampToValueAtTime(700, t + 0.07);
      const g = ac.createGain();
      g.gain.setValueAtTime(0.25 * strength + 0.03, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.12);
      o.connect(g).connect(ac.destination); o.start(t); o.stop(t + 0.13);
    },
    chime(good) {
      if (!ac || G.muted) return;
      const notes = good ? [523, 659, 784] : [392, 330, 262];
      notes.forEach((f, i) => {
        const t = ac.currentTime + i * 0.13;
        const o = ac.createOscillator(); o.type = 'triangle'; o.frequency.value = f;
        const g = ac.createGain();
        g.gain.setValueAtTime(0.16, t);
        g.gain.exponentialRampToValueAtTime(0.001, t + 0.4);
        o.connect(g).connect(ac.destination); o.start(t); o.stop(t + 0.42);
      });
    },
  };
})();

// ---- input ----
canvas.addEventListener('mousemove', (e) => { G.mouse.x = e.clientX; G.mouse.y = e.clientY; });
canvas.addEventListener('mousedown', (e) => {
  audio.ensure();
  G.mouse.down = true;
  if (G.screen === 'title') {
    for (let i = 0; i < 3; i++) {
      const b = diffButton(i);
      if (e.clientX > b.x && e.clientX < b.x + b.w && e.clientY > b.y && e.clientY < b.y + b.h) {
        G.difficulty = i; startMatch(); return;
      }
    }
    return;
  }
  if (G.screen === 'endBanner') { advanceAfterBanner(); return; }
  if (G.screen === 'matchOver') { G.screen = 'title'; return; }
  if (G.phase === 'aim' && G.turn === 0) { G.phase = 'charging'; G.power = 0; G.chargeDir = 1; }
});
window.addEventListener('mouseup', () => {
  if (G.phase === 'charging' && G.turn === 0) {
    const speed = 2.0 + (G.power / 100) * 5.6;
    deliver(0, G.aimAngle, speed, G.spin, 'your shot');
    say('Stone away! Hold mouse / S to sweep.');
  }
  G.mouse.down = false;
});
window.addEventListener('keydown', (e) => {
  const k = e.key.toLowerCase();
  if (k === 'm') { G.muted = !G.muted; say(G.muted ? 'Sound off.' : 'Sound on.'); }
  if (k === 'r' && G.screen !== 'title') { G.screen = 'title'; say('Back to title.'); }
  if (G.screen === 'title' && ['1', '2', '3'].includes(k)) { G.difficulty = Number(k) - 1; startMatch(); }
  if (G.screen === 'endBanner' && (k === ' ' || k === 'enter')) advanceAfterBanner();
  if (G.screen === 'matchOver' && (k === ' ' || k === 'enter')) G.screen = 'title';
  if (G.phase === 'aim' || G.phase === 'charging') {
    if (k === 'a' || k === 'arrowleft') G.spin = Math.max(-1, G.spin - 0.15);
    if (k === 'd' || k === 'arrowright') G.spin = Math.min(1, G.spin + 0.15);
    if (k === ' ' && G.phase === 'aim' && G.turn === 0 && !e.repeat) { audio.ensure(); G.phase = 'charging'; G.power = 0; G.chargeDir = 1; }
  }
  if (k === 's') G.sweepKey = true;
});
window.addEventListener('keyup', (e) => {
  const k = e.key.toLowerCase();
  if (k === 's') G.sweepKey = false;
  if (k === ' ' && G.phase === 'charging' && G.turn === 0) {
    const speed = 2.0 + (G.power / 100) * 5.6;
    deliver(0, G.aimAngle, speed, G.spin, 'your shot');
    say('Stone away! Hold mouse / S to sweep.');
  }
});
function diffButton(i) {
  const w = 190, h = 52, gap = 22;
  return { x: W / 2 - (w * 3 + gap * 2) / 2 + i * (w + gap), y: H * 0.68, w, h };
}

// ---- update ----
function update(dt) {
  G.time += dt;
  for (const p of G.particles) { p.life -= dt; p.x += p.vx * dt; p.y += p.vy * dt; }
  G.particles = G.particles.filter((p) => p.life > 0);
  for (const t of G.sweepTrail) t.life -= dt;
  G.sweepTrail = G.sweepTrail.filter((t) => t.life > 0);
  if (G.screen !== 'play') return;

  if (G.phase === 'aim' || G.phase === 'charging') {
    if (G.turn === 0) {
      const wx = (G.mouse.x - ox) / scale, wy = (G.mouse.y - oy) / scale;
      G.aimAngle = Math.max(-0.16, Math.min(0.16, Math.atan2(wy, Math.max(1, wx - SHEET.hackX))));
    }
    if (G.phase === 'charging') {
      G.power += G.chargeDir * dt * 62;
      if (G.power >= 100) { G.power = 100; G.chargeDir = -1; }
      if (G.power <= 0) { G.power = 0; G.chargeDir = 1; }
    }
  } else if (G.phase === 'aiWait') {
    G.aiTimer -= dt;
    if (G.aiTimer <= 0) {
      const shot = planAiShot(G.stones, 1, stonesLeft(1), rng, G.difficulty);
      G.spin = shot.spin;
      deliver(1, shot.angle, shot.speed, shot.spin, shot.label);
      say(`CPU throws a ${shot.label}…`);
    }
  } else if (G.phase === 'sliding') {
    G.slideTime += dt;
    const d = G.delivered;
    const speed = d ? Math.hypot(d.vx, d.vy) : 0;
    // Sweeping: player holds mouse/S on own stone; CPU sweeps its draws.
    if (d && d.live && speed > 0.4) {
      if (d.team === 0) G.sweeping = G.mouse.down || !!G.sweepKey;
      else G.sweeping = d.x > SHEET.hogX - 1 && d.x < SHEET.teeX - 1.2 && speed < 3.4 && G.lastShotLabel.includes('draw');
    } else G.sweeping = false;
    if (G.sweeping && d) {
      const ahead = 0.55;
      const sp = Math.max(0.001, speed);
      G.sweepTrail.push({
        x: d.x + (d.vx / sp) * ahead, y: d.y + (d.vy / sp) * ahead,
        life: 1.15, wobble: Math.sin(G.time * 26) * 0.16,
      });
      if (G.sweepTrail.length > 90) G.sweepTrail.shift();
    }
    audio.rumbleLevel(speed);
    audio.sweepLevel(G.sweeping);
    const steps = Math.max(1, Math.round(dt / (1 / 240)));
    for (let i = 0; i < steps; i++) {
      const events = stepPhysics(G.stones, dt / steps, d, G.sweeping);
      for (const ev of events) {
        audio.clack(ev.strength);
        for (let n = 0; n < 7; n++) {
          G.particles.push({
            x: ev.x, y: ev.y, life: 0.35 + rng() * 0.25,
            vx: (rng() - 0.5) * 1.6, vy: (rng() - 0.5) * 1.6,
          });
        }
      }
    }
    if (!anyMoving(G.stones) || G.slideTime > 25) finishDelivery();
  }
}

// ---- rendering ----
const iceScratches = (() => {
  const r = makeRng(4242); const out = [];
  for (let i = 0; i < 130; i++) out.push({ x: r() * 17.5, y: (r() - 0.5) * 4.8, len: 0.3 + r() * 1.6, a: (r() - 0.5) * 0.25, o: 0.04 + r() * 0.08 });
  return out;
})();
const crowd = (() => {
  const r = makeRng(99); const out = [];
  const hues = ['#5b7fa6', '#a65b5b', '#6fa66f', '#a68a5b', '#7d6fa6', '#b8c4d4'];
  for (let i = 0; i < 420; i++) out.push({ x: r(), y: r(), c: hues[(r() * hues.length) | 0], r: 2.4 + r() * 2.6 });
  return out;
})();

function roundRect(x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}
function text(str, x, y, size, color, align = 'center', weight = 700) {
  ctx.font = `${weight} ${size}px "Segoe UI", system-ui, sans-serif`;
  ctx.fillStyle = color; ctx.textAlign = align; ctx.textBaseline = 'middle';
  ctx.fillText(str, x, y);
}

function drawArena() {
  const grad = ctx.createLinearGradient(0, 0, 0, H);
  grad.addColorStop(0, '#16233a'); grad.addColorStop(0.5, '#1d2f4d'); grad.addColorStop(1, '#101a2c');
  ctx.fillStyle = grad; ctx.fillRect(0, 0, W, H);
  // Crowd banks top and bottom.
  for (const c of crowd) {
    const top = c.y < 0.5;
    const yy = top ? 8 + c.y * 2 * (oy - SHEET.halfWidth * scale - 46)
      : H - 8 - (c.y - 0.5) * 2 * (H - (oy + SHEET.halfWidth * scale) - 92);
    ctx.fillStyle = c.c; ctx.globalAlpha = 0.34;
    ctx.beginPath(); ctx.arc(c.x * W, yy, c.r, 0, 7); ctx.fill();
  }
  ctx.globalAlpha = 1;
  // Advertising boards along both sides.
  const boardY1 = py(-SHEET.halfWidth) - 34, boardY2 = py(SHEET.halfWidth) + 8;
  for (const by of [boardY1, boardY2]) {
    ctx.fillStyle = '#0e3a5c'; ctx.fillRect(px(-1.1), by, 18.9 * scale, 26);
    ctx.fillStyle = '#ffd23e'; ctx.fillRect(px(-1.1), by, 18.9 * scale, 3);
    if (by < oy) text('HAMMER TIME CURLING CLUB', W / 2, by + 14, 15, '#cfe6ff');
  }
}

function drawSheet() {
  const x0 = px(-1.1), x1 = px(17.8), y0 = py(-SHEET.halfWidth), y1 = py(SHEET.halfWidth);
  const ice = ctx.createLinearGradient(0, y0, 0, y1);
  ice.addColorStop(0, '#dceefb'); ice.addColorStop(0.5, '#f4faff'); ice.addColorStop(1, '#d3e7f7');
  ctx.fillStyle = ice;
  roundRect(x0, y0, x1 - x0, y1 - y0, 10); ctx.fill();
  ctx.strokeStyle = 'rgba(70,120,170,0.5)'; ctx.lineWidth = 2; ctx.stroke();
  ctx.save();
  roundRect(x0, y0, x1 - x0, y1 - y0, 10); ctx.clip();
  // Scratches and pebble sheen.
  for (const s of iceScratches) {
    ctx.strokeStyle = `rgba(120,160,200,${s.o})`; ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(px(s.x), py(s.y));
    ctx.lineTo(px(s.x + Math.cos(s.a) * s.len), py(s.y + Math.sin(s.a) * s.len));
    ctx.stroke();
  }
  // House rings: 12ft blue, 8ft white, 4ft red, button white.
  const rings = [[SHEET.houseR, '#2b6cb0'], [1.22, '#ffffff'], [0.61, '#d53a3a'], [0.15, '#ffffff']];
  for (const [r, c] of rings) {
    ctx.fillStyle = c;
    ctx.beginPath(); ctx.arc(px(SHEET.teeX), py(0), r * scale, 0, 7); ctx.fill();
    ctx.strokeStyle = 'rgba(40,70,110,0.35)'; ctx.lineWidth = 1.5; ctx.stroke();
  }
  // Lines: centre, tee, hog (thick red), back, hack marks.
  ctx.strokeStyle = 'rgba(60,100,150,0.55)'; ctx.lineWidth = 2;
  ctx.beginPath(); ctx.moveTo(x0, py(0)); ctx.lineTo(x1, py(0)); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(px(SHEET.teeX), y0); ctx.lineTo(px(SHEET.teeX), y1); ctx.stroke();
  ctx.strokeStyle = '#d53a3a'; ctx.lineWidth = Math.max(5, scale * 0.1);
  ctx.beginPath(); ctx.moveTo(px(SHEET.hogX), y0); ctx.lineTo(px(SHEET.hogX), y1); ctx.stroke();
  ctx.strokeStyle = 'rgba(60,100,150,0.8)'; ctx.lineWidth = 3;
  ctx.beginPath(); ctx.moveTo(px(SHEET.backX), y0); ctx.lineTo(px(SHEET.backX), y1); ctx.stroke();
  ctx.fillStyle = '#33475e';
  for (const sgn of [-1, 1]) ctx.fillRect(px(SHEET.hackX) - 4, py(sgn * 0.32) - 3, 26, 6);
  text('HOG LINE', px(SHEET.hogX), y1 - 13, 11, 'rgba(160,40,40,0.85)');
  text('HOUSE', px(SHEET.teeX), y0 + 14, 11, 'rgba(40,80,130,0.8)');
  ctx.restore();
}

function drawStone(s, ghost = false) {
  const x = px(s.x), y = py(s.y), r = SHEET.stoneR * scale;
  ctx.save();
  if (ghost) ctx.globalAlpha = 0.45;
  ctx.fillStyle = 'rgba(30,50,80,0.28)';
  ctx.beginPath(); ctx.ellipse(x + 3, y + r * 0.55, r * 1.02, r * 0.42, 0, 0, 7); ctx.fill();
  const body = ctx.createRadialGradient(x - r * 0.35, y - r * 0.4, r * 0.15, x, y, r);
  body.addColorStop(0, '#c9d2da'); body.addColorStop(0.65, '#8d99a4'); body.addColorStop(1, '#5d6873');
  ctx.fillStyle = body;
  ctx.beginPath(); ctx.arc(x, y, r, 0, 7); ctx.fill();
  ctx.strokeStyle = 'rgba(40,55,70,0.6)'; ctx.lineWidth = 1.5; ctx.stroke();
  // Coloured handle, rotating with the stone's spin.
  ctx.translate(x, y); ctx.rotate(s.angle);
  ctx.fillStyle = TEAM[s.team].dark;
  ctx.beginPath(); ctx.arc(0, 0, r * 0.62, 0, 7); ctx.fill();
  ctx.fillStyle = TEAM[s.team].handle;
  roundRect(-r * 0.52, -r * 0.17, r * 1.04, r * 0.34, r * 0.16); ctx.fill();
  ctx.fillStyle = 'rgba(255,255,255,0.75)';
  ctx.beginPath(); ctx.arc(-r * 0.3, -r * 0.34, r * 0.13, 0, 7); ctx.fill();
  ctx.restore();
}

function drawSweepers() {
  const d = G.delivered;
  if (!G.sweeping || !d || !d.live) return;
  const sp = Math.max(0.001, Math.hypot(d.vx, d.vy));
  const ux = d.vx / sp, uy = d.vy / sp;
  for (const side of [-1, 1]) {
    const bx = d.x + ux * 0.62 - uy * side * 0.34;
    const by = d.y + uy * 0.62 + ux * side * 0.34;
    const wob = Math.sin(G.time * 26 + side) * 0.14;
    // Broom head scrubbing the ice in front of the stone.
    ctx.strokeStyle = '#7a4a21'; ctx.lineWidth = 3.5;
    ctx.beginPath(); ctx.moveTo(px(bx - ux * 0.42), py(by - uy * 0.42 + wob * 0.4));
    ctx.lineTo(px(bx + ux * 0.1), py(by + uy * 0.1 + wob)); ctx.stroke();
    ctx.strokeStyle = '#e8c832'; ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.moveTo(px(bx + ux * 0.1 - uy * 0.16), py(by + uy * 0.1 + ux * 0.16 + wob));
    ctx.lineTo(px(bx + ux * 0.1 + uy * 0.16), py(by + uy * 0.1 - ux * 0.16 + wob));
    ctx.stroke();
    // Sweeper body (top-down): jacket capsule + head.
    const sx = bx - ux * 0.55, sy = by - uy * 0.55;
    ctx.fillStyle = 'rgba(30,50,80,0.25)';
    ctx.beginPath(); ctx.ellipse(px(sx) + 2, py(sy) + 5, scale * 0.2, scale * 0.1, 0, 0, 7); ctx.fill();
    ctx.fillStyle = TEAM[d.team].color;
    ctx.beginPath(); ctx.arc(px(sx), py(sy), scale * 0.19, 0, 7); ctx.fill();
    ctx.fillStyle = '#f2c79b';
    ctx.beginPath(); ctx.arc(px(sx + ux * 0.08), py(sy + uy * 0.08), scale * 0.1, 0, 7); ctx.fill();
  }
}

function drawTrailAndParticles() {
  for (const t of G.sweepTrail) {
    ctx.fillStyle = `rgba(120,190,240,${Math.max(0, t.life / 1.15) * 0.34})`;
    ctx.beginPath();
    ctx.ellipse(px(t.x), py(t.y + t.wobble), scale * 0.34, scale * 0.11, 0, 0, 7);
    ctx.fill();
  }
  ctx.fillStyle = 'rgba(240,250,255,0.9)';
  for (const p of G.particles) {
    ctx.globalAlpha = Math.max(0, p.life * 2.4);
    ctx.beginPath(); ctx.arc(px(p.x), py(p.y), 2.4, 0, 7); ctx.fill();
  }
  ctx.globalAlpha = 1;
}

function drawAimPreview() {
  if (G.screen !== 'play' || (G.phase !== 'aim' && G.phase !== 'charging') || G.turn !== 0) return;
  const speed = G.phase === 'charging' ? 2.0 + (G.power / 100) * 5.6 : speedForDistance(SHEET.teeX + 0.15);
  const sim = simulateShot(G.stones, 0, G.aimAngle, speed, G.spin);
  ctx.fillStyle = 'rgba(226,59,59,0.75)';
  sim.path.forEach((p, i) => {
    if (i % 2) return;
    ctx.beginPath(); ctx.arc(px(p.x), py(p.y), 3.2, 0, 7); ctx.fill();
  });
  if (sim.stone.live) {
    ctx.strokeStyle = '#e23b3b'; ctx.lineWidth = 2.5;
    ctx.setLineDash([5, 4]);
    ctx.beginPath(); ctx.arc(px(sim.stone.x), py(sim.stone.y), SHEET.stoneR * scale + 3, 0, 7); ctx.stroke();
    ctx.setLineDash([]);
  }
  drawStone({ team: 0, x: SHEET.hackX, y: 0, angle: 0 }, true);
}

function drawHud() {
  // Top scoreboard.
  const bw = Math.min(680, W - 40), bx = (W - bw) / 2, by = 12, bh = 86;
  ctx.fillStyle = 'rgba(10,20,38,0.88)';
  roundRect(bx, by, bw, bh, 12); ctx.fill();
  ctx.strokeStyle = 'rgba(140,190,240,0.5)'; ctx.lineWidth = 1.5; ctx.stroke();
  const endsShown = Math.max(ENDS_IN_MATCH, G.end);
  const colW = (bw - 190) / (endsShown + 1);
  text('END', bx + 66, by + 18, 12, '#9fc3e8');
  for (let e = 0; e < endsShown; e++) text(String(e + 1), bx + 120 + colW * e + colW / 2, by + 18, 13, e + 1 === G.end ? '#ffd23e' : '#9fc3e8');
  text('TOTAL', bx + 120 + colW * endsShown + colW / 2, by + 18, 12, '#ffd23e');
  for (let t = 0; t < 2; t++) {
    const ry = by + 42 + t * 27;
    ctx.fillStyle = TEAM[t].color;
    ctx.beginPath(); ctx.arc(bx + 26, ry, 9, 0, 7); ctx.fill();
    text(TEAM[t].name, bx + 66, ry, 16, '#ffffff');
    if (G.hammer === t) text('HAMMER', bx + 66, ry + 0, 1, 'rgba(0,0,0,0)'); // label drawn below
    for (let e = 0; e < endsShown; e++) {
      const v = G.scores[t][e];
      text(v === undefined ? '·' : String(v), bx + 120 + colW * e + colW / 2, ry, 16, '#e8f2ff');
    }
    text(String(totalScore(t)), bx + 120 + colW * endsShown + colW / 2, ry, 19, '#ffd23e');
    if (G.hammer === t) {
      ctx.fillStyle = '#ffd23e';
      roundRect(bx + 92, ry - 10, 24, 20, 5); ctx.fill();
      text('H', bx + 104, ry + 1, 14, '#24344d');
    }
  }
  // Stones remaining pips + turn indicator, under the sheet.
  const infoY = py(SHEET.halfWidth) + 74;
  for (let t = 0; t < 2; t++) {
    const startX = t === 0 ? 36 : W - 36 - STONES_PER_END * 24;
    text(t === 0 ? 'YOUR STONES' : 'CPU STONES', startX + STONES_PER_END * 12, infoY - 17, 11, '#9fc3e8');
    for (let i = 0; i < STONES_PER_END; i++) {
      ctx.globalAlpha = i < stonesLeft(t) ? 1 : 0.18;
      ctx.fillStyle = TEAM[t].color;
      ctx.beginPath(); ctx.arc(startX + 11 + i * 24, infoY + 4, 9, 0, 7); ctx.fill();
      ctx.fillStyle = 'rgba(255,255,255,0.65)';
      ctx.beginPath(); ctx.arc(startX + 8 + i * 24, infoY + 1, 3, 0, 7); ctx.fill();
    }
    ctx.globalAlpha = 1;
  }
  const turnMsg = G.screen !== 'play' ? ''
    : G.phase === 'sliding' ? (G.sweeping ? 'SWEEP! SWEEP!' : 'Stone sliding…')
    : G.turn === 0 ? 'YOUR TURN — aim with mouse' : 'CPU TURN';
  text(turnMsg, W / 2, infoY - 16, 17, G.sweeping ? '#7ee2ff' : '#ffffff');
  text(G.message, W / 2, infoY + 8, 14, '#cfe6ff', 'center', 500);
  // Power + spin meters (player aiming).
  if (G.screen === 'play' && G.turn === 0 && (G.phase === 'aim' || G.phase === 'charging')) {
    const mw = 330, mx = W / 2 - mw / 2, my = H - 46;
    text('POWER', mx - 8, my + 9, 12, '#9fc3e8', 'right');
    ctx.fillStyle = 'rgba(10,20,38,0.85)'; roundRect(mx, my, mw, 18, 9); ctx.fill();
    const pw = G.phase === 'charging' ? G.power : 0;
    const pg = ctx.createLinearGradient(mx, 0, mx + mw, 0);
    pg.addColorStop(0, '#3fae5a'); pg.addColorStop(0.55, '#f2b705'); pg.addColorStop(1, '#e23b3b');
    ctx.fillStyle = pg;
    if (pw > 0) { roundRect(mx + 2, my + 2, (mw - 4) * pw / 100, 14, 7); ctx.fill(); }
    // Draw-weight marker: power that stops on the button.
    const drawPower = (speedForDistance(SHEET.teeX + 0.15) - 2.0) / 5.6 * 100;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(mx + mw * drawPower / 100 - 1.5, my - 4, 3, 26);
    text('draw', mx + mw * drawPower / 100, my - 13, 11, '#ffffff');
    text('CURL (A/D)', mx + mw + 14, my + 9, 12, '#9fc3e8', 'left');
    const sx = mx + mw + 92;
    ctx.fillStyle = 'rgba(10,20,38,0.85)'; roundRect(sx, my, 110, 18, 9); ctx.fill();
    ctx.fillStyle = '#7ee2ff';
    ctx.beginPath(); ctx.arc(sx + 55 + G.spin * 46, my + 9, 7, 0, 7); ctx.fill();
    text(G.spin < -0.1 ? '◀ in-turn' : G.spin > 0.1 ? 'out-turn ▶' : 'straight', sx + 55, my - 13, 11, '#cfe6ff');
  } else if (G.screen === 'play') {
    text('Hold mouse / S while your stone slides to sweep · M mute · R restart', W / 2, H - 26, 13, 'rgba(180,210,240,0.75)', 'center', 500);
  }
}

function drawTitle() {
  ctx.fillStyle = 'rgba(8,16,30,0.72)'; ctx.fillRect(0, 0, W, H);
  text('HAMMER TIME', W / 2, H * 0.2, 76, '#ffd23e');
  text('C U R L I N G', W / 2, H * 0.2 + 66, 44, '#ffffff');
  const lines = [
    'You (red) vs the CPU skip (yellow) — 4 ends, 8 stones each per end.',
    'Aim with the mouse · A/D sets curl · hold & release mouse (or Space) for power.',
    'While your stone slides, hold mouse / S to sweep: farther and straighter.',
    'Closest stone to the button scores — one point per stone beating their best.',
    'Winner of an end gives up the hammer (last stone). Blank end keeps it.',
    'Stones short of the hog line or past the back line are removed.',
  ];
  lines.forEach((l, i) => text(l, W / 2, H * 0.395 + i * 28, 18, '#dcecfb', 'center', 500));
  text('Choose your opponent:', W / 2, H * 0.68 - 42, 17, '#9fc3e8');
  DIFFS.forEach((d, i) => {
    const b = diffButton(i);
    const hover = G.mouse.x > b.x && G.mouse.x < b.x + b.w && G.mouse.y > b.y && G.mouse.y < b.y + b.h;
    ctx.fillStyle = hover ? '#f2b705' : 'rgba(20,40,70,0.95)';
    roundRect(b.x, b.y, b.w, b.h, 12); ctx.fill();
    ctx.strokeStyle = '#ffd23e'; ctx.lineWidth = 2; ctx.stroke();
    text(`${i + 1} · ${d}`, b.x + b.w / 2, b.y + b.h / 2 + 1, 21, hover ? '#24344d' : '#ffffff');
  });
}

function drawBanner() {
  if (G.screen === 'endBanner' && G.banner) {
    // Highlight counting stones.
    for (const s of G.countingFlash) {
      ctx.strokeStyle = `rgba(255,210,62,${0.65 + Math.sin(G.time * 5) * 0.35})`;
      ctx.lineWidth = 4;
      ctx.beginPath(); ctx.arc(px(s.x), py(s.y), SHEET.stoneR * scale + 7, 0, 7); ctx.stroke();
    }
    const bw = 560, bh = 150, bx = W / 2 - bw / 2, by = H * 0.3;
    ctx.fillStyle = 'rgba(10,20,38,0.92)'; roundRect(bx, by, bw, bh, 16); ctx.fill();
    ctx.strokeStyle = '#ffd23e'; ctx.lineWidth = 2.5; ctx.stroke();
    text(G.banner.title, W / 2, by + 48, 40, '#ffd23e');
    text(G.banner.sub, W / 2, by + 92, 18, '#dcecfb', 'center', 500);
    text(G.banner.lastEnd ? 'Click / Space for the final result' : 'Click / Space for the next end', W / 2, by + 122, 15, '#9fc3e8', 'center', 500);
  }
  if (G.screen === 'matchOver') {
    ctx.fillStyle = 'rgba(8,16,30,0.78)'; ctx.fillRect(0, 0, W, H);
    const won = totalScore(0) > totalScore(1);
    text(won ? '🏆 YOU WIN!' : 'CPU WINS', W / 2, H * 0.34, 68, won ? '#ffd23e' : '#ffffff');
    text(`Final score — You ${totalScore(0)} : ${totalScore(1)} CPU`, W / 2, H * 0.34 + 66, 26, '#dcecfb');
    text(won ? 'The club trophy is yours. Hurry hard!' : 'The CPU skip takes the trophy this time.', W / 2, H * 0.34 + 108, 18, '#9fc3e8', 'center', 500);
    text('Click / Space to play again', W / 2, H * 0.34 + 160, 17, '#ffd23e');
  }
}

function render() {
  drawArena();
  drawSheet();
  drawTrailAndParticles();
  const sorted = [...G.stones].filter((s) => s.live).sort((a, b) => a.y - b.y);
  for (const s of sorted) drawStone(s);
  drawSweepers();
  drawAimPreview();
  drawHud();
  if (G.screen === 'title') drawTitle();
  drawBanner();
}

// ---- boot ----
if (shotName) {
  stageShot(shotName, { G, startMatch, deliver, finishEnd, say, rng });
  statusEl.textContent = `shot:${shotName}:ready`;
  const frame = () => { G.time += 1 / 60; render(); requestAnimationFrame(frame); };
  requestAnimationFrame(frame);
} else {
  say('Pick an opponent to start.');
  let last = performance.now();
  const frame = (now) => {
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    update(dt);
    render();
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}
