// Hammer Time Curling — core engine: sheet geometry, stone physics, end scoring,
// and the AI skip's shot planner. Pure logic, no DOM, so it can be simulated
// headlessly (the aim preview and the AI both run this same physics forward).
//
// Coordinates are metres on a horizontal sheet: x runs from the hack (left)
// toward the house (right), y runs across the sheet, centre line is y = 0.

export const SHEET = {
  halfWidth: 2.5,          // side boards at y = ±2.5
  hackX: 0,                // delivery point
  hogX: 5.2,               // far hog line: a stone must fully cross it to stay
  teeX: 14.0,              // centre of the house
  backX: 16.05,            // back line: fully past it and the stone is out
  endX: 17.1,              // end boards
  houseR: 1.83,            // 12-foot ring
  stoneR: 0.21,
};
export const STONES_PER_END = 8;
export const ENDS_IN_MATCH = 4;

const FRICTION = 0.82;       // m/s^2 of ice friction on a sliding stone
const SWEEP_FRICTION = 0.55; // multiplier while sweepers are working
const SWEEP_CURL = 0.4;      // sweeping also holds the stone straighter
const RESTITUTION = 0.92;    // stone-on-stone bounciness
const STOP_SPEED = 0.045;    // below this a stone is at rest

export function makeRng(seed) {
  let s = (seed >>> 0) || 1;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

export function newStone(team, x, y) {
  return { team, x, y, vx: 0, vy: 0, spin: 0, angle: 0, live: true, moving: false, touched: false, delivered: false };
}

export function speedOf(s) { return Math.hypot(s.vx, s.vy); }
export function distToTee(s) { return Math.hypot(s.x - SHEET.teeX, s.y); }

/** Launch speed (m/s) that friction alone would carry `dist` metres. */
export function speedForDistance(dist) { return Math.sqrt(2 * FRICTION * Math.max(0, dist)); }

/**
 * Advance every live stone by dt seconds. `sweeping` applies to the delivered
 * stone only. Returns collision events [{x, y, strength}] for sound/particles.
 */
export function stepPhysics(stones, dt, delivered, sweeping) {
  const events = [];
  for (const s of stones) {
    if (!s.live) continue;
    const sp = speedOf(s);
    if (sp <= 0) { s.moving = false; continue; }
    s.moving = true;
    const isDelivered = s === delivered;
    const fric = FRICTION * (isDelivered && sweeping ? SWEEP_FRICTION : 1);
    // Curl: lateral drift grows as the stone slows, like real ice.
    if (s.spin !== 0 && sp > STOP_SPEED) {
      const curlAccel = s.spin * 0.085 * Math.min(2.4, Math.max(0.55, 2.0 / sp))
        * (isDelivered && sweeping ? SWEEP_CURL : 1);
      const px = -s.vy / sp, py = s.vx / sp; // left-hand perpendicular
      s.vx += px * curlAccel * dt;
      s.vy += py * curlAccel * dt;
    }
    const nsp = speedOf(s);
    const drop = Math.min(nsp, fric * dt);
    if (nsp > 0) { s.vx -= (s.vx / nsp) * drop; s.vy -= (s.vy / nsp) * drop; }
    if (speedOf(s) < STOP_SPEED) { s.vx = 0; s.vy = 0; s.moving = false; }
    s.x += s.vx * dt;
    s.y += s.vy * dt;
    s.angle += s.spin * dt * 1.6;
    // Out of play: side boards, back line, end boards.
    if (Math.abs(s.y) > SHEET.halfWidth + SHEET.stoneR * 0.4
      || s.x - SHEET.stoneR > SHEET.backX
      || s.x > SHEET.endX) {
      s.live = false; s.vx = 0; s.vy = 0; s.moving = false;
    }
  }
  // Stone-stone collisions: equal masses, momentum exchange along the normal.
  for (let i = 0; i < stones.length; i++) {
    const a = stones[i];
    if (!a.live) continue;
    for (let j = i + 1; j < stones.length; j++) {
      const b = stones[j];
      if (!b.live) continue;
      const dx = b.x - a.x, dy = b.y - a.y;
      const d2 = dx * dx + dy * dy, min = SHEET.stoneR * 2;
      if (d2 >= min * min || d2 === 0) continue;
      const d = Math.sqrt(d2), nx = dx / d, ny = dy / d;
      const push = (min - d) / 2;
      a.x -= nx * push; a.y -= ny * push;
      b.x += nx * push; b.y += ny * push;
      const van = a.vx * nx + a.vy * ny, vbn = b.vx * nx + b.vy * ny;
      if (van - vbn <= 0) continue; // already separating
      const impulse = ((van - vbn) * (1 + RESTITUTION)) / 2;
      a.vx -= impulse * nx; a.vy -= impulse * ny;
      b.vx += impulse * nx; b.vy += impulse * ny;
      a.touched = true; b.touched = true;
      if (a === delivered || b === delivered) delivered.touched = true;
      events.push({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, strength: Math.min(1, (van - vbn) / 3) });
    }
  }
  return events;
}

export function anyMoving(stones) {
  return stones.some((s) => s.live && speedOf(s) > 0);
}

/** Hog-line rule, simplified: a delivered stone that stops short of fully
 *  crossing the hog line without touching another stone is removed. */
export function applyHogRule(delivered) {
  if (delivered && delivered.live && !delivered.touched
    && delivered.x + SHEET.stoneR <= SHEET.hogX) {
    delivered.live = false;
    return true;
  }
  return false;
}

/**
 * Proper curling scoring: only stones in the house count, only the team with
 * the closest stone scores, one point per stone closer than the opponent's best.
 * Returns { team: 0|1|null, points, counting: [stones] }.
 */
export function scoreEnd(stones) {
  const inHouse = stones
    .filter((s) => s.live && distToTee(s) <= SHEET.houseR + SHEET.stoneR)
    .sort((a, b) => distToTee(a) - distToTee(b));
  if (!inHouse.length) return { team: null, points: 0, counting: [] };
  const team = inHouse[0].team;
  const oppBest = inHouse.find((s) => s.team !== team);
  const limit = oppBest ? distToTee(oppBest) : Infinity;
  const counting = inHouse.filter((s) => s.team === team && distToTee(s) < limit);
  return { team, points: counting.length, counting };
}

/** Simulate one delivery to rest on a cloned stone set. Returns final stones + path. */
export function simulateShot(stones, team, aimAngle, speed, spin, sweeping = false) {
  const sim = stones.filter((s) => s.live).map((s) => ({ ...s, vx: 0, vy: 0 }));
  const stone = newStone(team, SHEET.hackX, 0);
  stone.vx = Math.cos(aimAngle) * speed;
  stone.vy = Math.sin(aimAngle) * speed;
  stone.spin = spin;
  stone.delivered = true;
  sim.push(stone);
  const path = [{ x: stone.x, y: stone.y }];
  const dt = 1 / 120;
  for (let t = 0; t < 30 && anyMoving(sim); t += dt) {
    stepPhysics(sim, dt, stone, sweeping);
    if (path.length === 0 || Math.hypot(stone.x - path[path.length - 1].x, stone.y - path[path.length - 1].y) > 0.35) {
      path.push({ x: stone.x, y: stone.y });
    }
  }
  applyHogRule(stone);
  return { stones: sim, stone, path };
}

/** Positional value of a stone layout for `team` (higher is better). */
function evaluate(stones, team) {
  const res = scoreEnd(stones);
  let value = 0;
  if (res.team === team) value += 3 + res.points * 2.2;
  else if (res.team !== null) value -= 3 + res.points * 2.2;
  for (const s of stones) {
    if (!s.live) continue;
    const d = distToTee(s);
    const sign = s.team === team ? 1 : -1;
    if (d <= SHEET.houseR + SHEET.stoneR) value += sign * (1.6 - d * 0.55);
    else if (s.x > SHEET.hogX && s.x < SHEET.teeX - SHEET.houseR && Math.abs(s.y) < 1.1) {
      value += sign * 0.35; // a guard in front of the house
    }
  }
  return value;
}

/**
 * The AI skip: tries a menu of candidate shots (draws to several spots,
 * guards, takeouts, freezes), simulates each with the real physics, and
 * picks the best outcome — then adds execution error scaled by difficulty
 * (0 = rookie, 1 = club, 2 = champion).
 */
export function planAiShot(stones, team, stonesLeft, rng, difficulty) {
  const live = stones.filter((s) => s.live);
  const oppInHouse = live.filter((s) => s.team !== team && distToTee(s) <= SHEET.houseR + SHEET.stoneR)
    .sort((a, b) => distToTee(a) - distToTee(b));
  const mineInHouse = live.filter((s) => s.team === team && distToTee(s) <= SHEET.houseR + SHEET.stoneR);
  const candidates = [];
  const drawTo = (tx, ty, label) => {
    for (const spin of [-0.85, 0.85]) {
      // Aim off-centre to allow for the curl, then let simulation judge it.
      const curlAllowance = spin * 0.55;
      const angle = Math.atan2(ty - curlAllowance, tx - SHEET.hackX);
      const dist = Math.hypot(tx - SHEET.hackX, ty);
      candidates.push({ angle, speed: speedForDistance(dist + 0.15), spin, label });
    }
  };
  // Draws: button, front of house, back of house, either side.
  drawTo(SHEET.teeX, 0, 'draw to the button');
  drawTo(SHEET.teeX - 0.9, 0.25, 'draw to the front');
  drawTo(SHEET.teeX + 0.85, -0.2, 'draw to the back');
  drawTo(SHEET.teeX - 0.35, 0.95, 'draw to the side');
  drawTo(SHEET.teeX - 0.35, -0.95, 'draw to the side');
  // Guards, useful early or when protecting a stone.
  if (stonesLeft > 2 || mineInHouse.length) {
    drawTo(SHEET.teeX - SHEET.houseR - 1.15, 0.1, 'guard');
    drawTo(SHEET.teeX - SHEET.houseR - 0.55, -0.35, 'tight guard');
  }
  // Takeouts and freezes on the opponent's best stones.
  for (const target of oppInHouse.slice(0, 3)) {
    for (const spin of [-0.6, 0.6]) {
      const angle = Math.atan2(target.y - spin * 0.4, target.x - SHEET.hackX);
      const dist = Math.hypot(target.x - SHEET.hackX, target.y);
      candidates.push({ angle, speed: speedForDistance(dist) * 1.45, spin, label: 'takeout' });
      candidates.push({ angle, speed: speedForDistance(dist) * 1.18, spin, label: 'hit and roll' });
    }
    drawTo(target.x - SHEET.stoneR * 2.1, target.y, 'freeze');
  }
  let best = null;
  for (const c of candidates) {
    const { stones: after } = simulateShot(live, team, c.angle, c.speed, c.spin);
    let value = evaluate(after, team);
    // Late in the end with the hammer, chase points; without it, blanking is fine.
    if (c.label === 'guard' && oppInHouse.length && !mineInHouse.length) value -= 0.8;
    if (c.label === 'takeout' && stonesLeft > 4) value -= 0.7; // build the end early, clear it late
    if (!best || value > best.value) best = { ...c, value };
  }
  // Execution error: rookies spray it, champions barely miss.
  const err = [0.011, 0.0055, 0.0022][difficulty] ?? 0.0055;
  const powerErr = [0.045, 0.024, 0.01][difficulty] ?? 0.024;
  const gauss = () => (rng() + rng() + rng() - 1.5) / 1.5;
  return {
    angle: best.angle + gauss() * err,
    speed: best.speed * (1 + gauss() * powerErr),
    spin: Math.max(-1, Math.min(1, best.spin + gauss() * 0.12)),
    label: best.label,
  };
}
