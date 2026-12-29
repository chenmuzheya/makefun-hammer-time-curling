// Screenshot scenes behind ?shot=cover|aim|sweep|score. Every scene is built by
// actually throwing stones through the real physics (engine.simulateShot /
// stepPhysics), then freezing the resulting state for the camera — so each
// frame is exactly what a moment of real play looks like.
import {
  SHEET, newStone, stepPhysics, simulateShot, speedForDistance, applyHogRule,
} from './engine.js';

/** Throw one completed stone to rest and fold it into the game state. */
function throwToRest(G, team, targetX, targetY, spin, weight = 1) {
  const angle = Math.atan2(targetY - spin * 0.55, targetX - SHEET.hackX);
  const dist = Math.hypot(targetX - SHEET.hackX, targetY);
  const res = simulateShot(G.stones, team, angle, speedForDistance(dist + 0.15) * weight, spin);
  G.stones = res.stones;
  G.thrown[team]++;
  return res.stone;
}

/** A mid-end layout: guards out front, both colours in the house. */
function buildMidEnd(G) {
  throwToRest(G, 0, SHEET.teeX - 2.9, 0.15, 0.8);          // red guard
  throwToRest(G, 1, SHEET.teeX + 0.55, -0.5, -0.8);        // yellow back of house
  throwToRest(G, 0, SHEET.teeX - 0.45, 0.55, 0.8);        // red front-left
  throwToRest(G, 1, SHEET.teeX - 0.1, 0.95, -0.7);        // yellow side
  throwToRest(G, 0, SHEET.teeX + 0.95, 0.75, 0.75);       // red back-right
  throwToRest(G, 1, SHEET.teeX - 2.35, -0.55, -0.8);      // yellow guard
}

/** Freeze a real draw part-way down the sheet, sweepers working, trail laid. */
function freezeSlidingStone(G, team, stopX, spin) {
  const stone = newStone(team, SHEET.hackX, 0);
  const angle = Math.atan2(-spin * 0.55, SHEET.teeX);
  const speed = speedForDistance(SHEET.teeX + 0.1);
  stone.vx = Math.cos(angle) * speed;
  stone.vy = Math.sin(angle) * speed;
  stone.spin = spin;
  stone.delivered = true;
  G.stones.push(stone);
  G.thrown[team]++;
  G.delivered = stone;
  G.phase = 'sliding';
  G.sweeping = true;
  G.time = 3.2;
  const dt = 1 / 240;
  let trailClock = 0;
  for (let t = 0; t < 20 && stone.x < stopX && stone.live; t += dt) {
    stepPhysics(G.stones, dt, stone, stone.x > SHEET.hogX - 1);
    trailClock += dt;
    if (stone.x > SHEET.hogX && trailClock > 0.055) {
      trailClock = 0;
      const sp = Math.max(0.001, Math.hypot(stone.vx, stone.vy));
      G.sweepTrail.push({
        x: stone.x + (stone.vx / sp) * 0.55,
        y: stone.y + (stone.vy / sp) * 0.55,
        life: 0.35 + Math.min(0.8, (stone.x - SHEET.hogX) / 9),
        wobble: Math.sin(t * 26) * 0.16,
      });
    }
  }
  applyHogRule(stone);
  return stone;
}

export function stageShot(name, api) {
  const { G, startMatch, finishEnd, say } = api;
  if (name === 'title') { G.screen = 'title'; buildMidEnd(G); return; }
  startMatch(); // end 1, CPU hammer, player throws first; scenes adjust from there
  G.scores = [[2], [1]];
  G.end = 2;
  G.hammer = 0;
  G.stones = [];
  G.thrown = [0, 0];
  G.turn = 1;

  if (name === 'aim') {
    buildMidEnd(G);
    G.turn = 0;
    G.phase = 'charging';
    G.power = 54;
    G.spin = 0.7;
    G.aimAngle = Math.atan2(-0.38, SHEET.teeX);
    say('Hold to charge power — release to deliver. White tick = draw weight.');
    return;
  }
  if (name === 'sweep') {
    buildMidEnd(G);
    G.turn = 0;
    freezeSlidingStone(G, 0, SHEET.teeX - 3.15, 0.8);
    say('SWEEP! SWEEP! Dragging it past the guard…');
    return;
  }
  if (name === 'score') {
    G.scores = [[2, 0], [1, 1]];
    G.end = 3;
    G.hammer = 1;
    throwToRest(G, 0, SHEET.teeX - 0.25, 0.3, 0.8);
    throwToRest(G, 1, SHEET.teeX + 0.7, -0.65, -0.8);
    throwToRest(G, 0, SHEET.teeX + 0.15, -0.35, -0.75);
    throwToRest(G, 1, SHEET.teeX - 1.0, 0.9, 0.7);
    throwToRest(G, 0, SHEET.teeX - 0.85, -0.55, 0.8);
    G.thrown = [8, 8];
    finishEnd(); // real scoring: banner + counting-stone highlights
    return;
  }
  // cover (default): mid-end, red stone sliding in under the brushes.
  buildMidEnd(G);
  G.turn = 0;
  freezeSlidingStone(G, 0, SHEET.teeX - 3.9, 0.8);
  say('SWEEP! Red drawing around the guard for shot stone…');
}
