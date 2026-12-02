// The promises the brick breaker's rules make, played out in node.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  COLS, ROWS, createGame, aimFrom, fire, step, trace, setGravity, addBrick, worth, armRainbow, armHalt, deleteLine,
  CHEER, ROW_PRIZES, BALL_R, GAP,
} from '../../public/apps/bent-bb/game.js';

// A small seeded generator, so a failure can be played again.
function seeded(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test('the field is 7 across and 11 down unless told otherwise', () => {
  assert.equal(COLS, 7);
  assert.equal(ROWS, 11);
  const game = createGame();
  assert.equal(game.cols, 7);
  assert.equal(game.rows, 11);
  assert.equal(game.grid.length, 77);
});

test('a drag sets direction and force, and never fires below the floor', () => {
  const game = createGame(7, 13, seeded(1));
  assert.equal(aimFrom(game, 0.2, -0.2), null, 'a tiny drag is a cancel');
  const up = aimFrom(game, 0, -3);
  assert.ok(Math.abs(up.vx) < 1e-9 && up.vy < 0);
  const far = aimFrom(game, 0, -6), farther = aimFrom(game, 0, -60);
  assert.ok(Math.hypot(far.vx, far.vy) > Math.hypot(up.vx, up.vy), 'farther is harder');
  assert.equal(farther.power, 1);
  for (const [dx, dy] of [[5, 2], [-5, 2], [5, 0], [-5, 0], [0.1, 9]]) {
    assert.ok(aimFrom(game, dx, dy).vy < 0, `drag ${dx},${dy} still goes up`);
  }
});

test('the level-1 brick takes one hit and the first volley is one ball', () => {
  const game = createGame(7, 13, seeded(2));
  assert.ok(game.bricks.length >= 1 && game.bricks.length < 7);
  assert.ok(game.bricks.every((b) => b.hits === worth(b.kind) && b.row === 1));
  fire(game, aimFrom(game, 0, -99));
  for (let i = 0; i < 20; i++) step(game, 1 / 60);
  assert.equal(game.balls.length, 1);
});

test('every ball comes home, stays in the field, and never sits inside a brick', () => {
  for (let seed = 1; seed <= 12; seed++) {
    const rng = seeded(seed * 7919);
    const [cols, rows] = seed % 2 ? [7, 14] : [20, 11];
    const game = createGame(cols, rows, rng);
    let volleys = 0;
    while (game.phase !== 'over' && volleys < 60) {
      if (game.phase === 'aim') {
        const level = game.level;
        const angle = (0.1 + 0.8 * rng()) * Math.PI;
        const reach = (0.3 + 0.7 * rng()) * game.maxDrag;
        assert.ok(fire(game, aimFrom(game, Math.cos(angle) * reach, -Math.sin(angle) * reach)));
        let frames = 0;
        while (game.phase !== 'aim' && game.phase !== 'over') {
          step(game, 1 / 60);
          frames += 1;
          assert.ok(frames < 60 * 600, `seed ${seed} level ${level}: volley never ended`);
          if (game.phase === 'volley') {
            assert.ok(game.balls.length + game.queue === level, 'one ball per level');
          }
          for (const ball of game.balls) {
            if (ball.state !== 'flying') continue;
            assert.ok(ball.x >= BALL_R - 1e-9 && ball.x <= cols - BALL_R + 1e-9);
            assert.ok(ball.y >= BALL_R - 1e-9 && ball.y <= rows - BALL_R + 1e-9);
            // No gravity: a ball in flight keeps exactly the speed it left with,
            // and is never left running level.
            const speed = Math.hypot(ball.vx, ball.vy);
            assert.ok(Math.abs(speed - Math.hypot(game.shot.vx, game.shot.vy)) < 1e-6);
            assert.ok(Math.abs(ball.vy) >= speed * 0.069);
            const brick = game.grid[Math.floor(ball.y) * cols + Math.floor(ball.x)];
            if (!brick) continue;
            const fx = ball.x - Math.floor(ball.x), fy = ball.y - Math.floor(ball.y);
            const inside = fx > GAP / 2 && fx < 1 - GAP / 2 && fy > GAP / 2 && fy < 1 - GAP / 2;
            assert.ok(!inside, `seed ${seed}: ball center inside a brick`);
          }
        }
        assert.equal(game.level, level + 1);
        volleys += 1;
      }
    }
    // Each new row carries the number of the round it arrived in.
    for (const b of game.bricks) {
      if (!b.dying) assert.ok(b.hits >= 1 && b.hits <= b.made * worth(b.kind));
    }
    if (game.phase === 'over') {
      assert.ok(game.bricks.some((b) => !b.dying && b.row >= rows - 1));
    }
  }
});

test('bricks step down one row a round and the new row carries the round', () => {
  const game = createGame(7, 14, seeded(5));
  fire(game, aimFrom(game, 0.3, -9));
  let hits = 0;
  while (game.phase !== 'aim') {
    step(game, 1 / 60);
    hits += game.events.filter((e) => e.type === 'hit').length;
    game.events.length = 0;
  }
  assert.equal(game.level, 2);
  assert.ok(game.bricks.some((b) => b.made === 2));
  for (const b of game.bricks) {
    if (b.dying) continue;
    assert.equal(b.row, b.made === 2 ? 1 : 2);
    if (b.made === 2) assert.equal(b.hits, 2 * worth(b.kind));
  }
  assert.ok(hits >= 0);
});

test('a landed ball sinks through the floor and is gone', () => {
  const game = createGame(7, 14, seeded(9));
  fire(game, aimFrom(game, 0.3, -9));
  let deepest = 0, sank = false;
  while (game.phase === 'volley') {
    step(game, 1 / 60);
    for (const ball of game.balls) {
      if (ball.state !== 'sinking') continue;
      sank = true;
      assert.equal(ball.vx, 0);
      deepest = Math.max(deepest, ball.y);
    }
  }
  assert.ok(sank && deepest > 14, 'it went below the floor line');
  assert.equal(game.balls.length, 0);
});

test('the aim preview stops at the first brick', () => {
  const game = createGame(7, 13, seeded(3));
  const brick = game.bricks[0];
  game.launcherX = brick.col + 0.5;
  const pts = trace(game, aimFrom(game, 0, -99), 200, 0.03);
  assert.ok(pts.length > 0);
  for (let i = 1; i < pts.length; i += 2) assert.ok(pts[i] > brick.row + 1 - GAP / 2);
});

test('with gravity on, every ball still comes home, and the switch works mid-volley', () => {
  for (let seed = 1; seed <= 8; seed++) {
    const rng = seeded(seed * 104729);
    const game = createGame(7, 14, rng, true);
    assert.ok(game.gravity > 0);
    let volleys = 0;
    while (game.phase !== 'over' && volleys < 40) {
      const angle = (0.1 + 0.8 * rng()) * Math.PI;
      const reach = (0.2 + 0.8 * rng()) * game.maxDrag;
      fire(game, aimFrom(game, Math.cos(angle) * reach, -Math.sin(angle) * reach));
      let frames = 0;
      while (game.phase !== 'aim' && game.phase !== 'over') {
        step(game, 1 / 60);
        frames += 1;
        // Flip the rule under the balls now and then.
        if (frames % 97 === 0) setGravity(game, !game.gravity);
        assert.ok(frames < 60 * 600, `seed ${seed}: volley never ended`);
      }
      volleys += 1;
    }
  }
});

test('gravity pulls a weak shot back down before it reaches the bricks', () => {
  const game = createGame(7, 14, seeded(4), true);
  fire(game, aimFrom(game, 0, -game.maxDrag * 0.3));
  let top = 14;
  while (game.phase === 'volley') {
    step(game, 1 / 60);
    for (const ball of game.balls) top = Math.min(top, ball.y);
  }
  assert.ok(top > 2.5, 'it turned round below the first row');
  assert.equal(game.bricks.filter((b) => b.hits === 1).length > 0, true);
});

// An empty field to build on.
function bare(cols = 7, rows = 14) {
  const game = createGame(cols, rows, seeded(11));
  game.bricks.length = 0;
  game.grid.fill(null);
  return game;
}

test('an explosive brick takes the eight round it, and no more', () => {
  const game = bare();
  const bomb = addBrick(game, 3, 4, 1, 'bomb');
  const ring = [];
  for (let dr = -1; dr <= 1; dr++) {
    for (let dc = -1; dc <= 1; dc++) if (dc || dr) ring.push(addBrick(game, 3 + dc, 4 + dr, 50));
  }
  const far = [addBrick(game, 5, 4, 50), addBrick(game, 3, 2, 50), addBrick(game, 1, 6, 50)];
  // Clear the way in from below and fire straight up at it.
  const below = ring.find((b) => b.col === 3 && b.row === 5);
  game.bricks.splice(game.bricks.indexOf(below), 1);
  game.grid[5 * 7 + 3] = null;
  game.launcherX = 3.5;
  fire(game, aimFrom(game, 0, -99));
  let explosions = 0;
  for (let i = 0; i < 120 && !bomb.dying; i++) {
    step(game, 1 / 60);
    explosions += game.events.filter((e) => e.type === 'explode').length;
    game.events.length = 0;
  }
  assert.ok(bomb.dying);
  assert.equal(explosions, 1);
  for (const b of ring) if (b !== below) assert.ok(b.dying && b.hits === 0, `ring ${b.col},${b.row}`);
  for (const b of far) assert.ok(!b.dying && b.hits === 50, `far ${b.col},${b.row}`);
  // All of them are gone from the picture within a second or so.
  for (let i = 0; i < 90; i++) step(game, 1 / 60);
  assert.ok(!game.bricks.includes(bomb) && ring.every((b) => b === below || !game.bricks.includes(b)));
  assert.ok(far.every((b) => game.bricks.includes(b)));
});

test('explosive bricks set each other off, and carry twice the number', () => {
  const game = bare();
  const first = addBrick(game, 2, 4, 1, 'bomb');
  const second = addBrick(game, 3, 4, 9, 'bomb');
  const beyond = addBrick(game, 4, 4, 50);
  const outside = addBrick(game, 5, 4, 50);
  game.launcherX = 2.5;
  fire(game, aimFrom(game, 0, -99));
  for (let i = 0; i < 120 && !first.dying; i++) step(game, 1 / 60);
  assert.ok(first.dying && second.dying && beyond.dying && !outside.dying);
  assert.ok([first, second, beyond, outside].every((b) => b.kind === 'bomb' || b.kind === null));

  let bombs = 0, bricks = 0;
  for (let seed = 1; seed <= 300; seed++) {
    const g = createGame(19, 11, seeded(seed));
    for (const b of g.bricks) {
      bricks += 1;
      if (b.kind === 'bomb') { bombs += 1; assert.equal(b.hits, 2); } else assert.equal(b.hits, 1);
    }
  }
  assert.ok(bombs / bricks > 0.03 && bombs / bricks < 0.07, `bomb share ${bombs / bricks}`);
});

// Play one straight-up volley through to the next turn.
function playOut(game) {
  fire(game, aimFrom(game, 0, -99));
  const seen = [];
  while (game.phase !== 'aim' && game.phase !== 'over') {
    step(game, 1 / 60);
    seen.push(...game.events.map((e) => e.type));
    game.events.length = 0;
  }
  return seen;
}

test('a blast radiates: each brick goes as the wave from the middle reaches it', () => {
  const game = bare();
  const first = addBrick(game, 1, 4, 1, 'bomb');
  const side = addBrick(game, 2, 4, 50);
  const corner = addBrick(game, 2, 3, 50);
  const second = addBrick(game, 0, 5, 9, 'bomb');
  const chained = addBrick(game, 0, 6, 50); // only the second blast reaches it
  game.launcherX = 1.5;
  fire(game, aimFrom(game, 0, -99));
  const all = [first, side, corner, second, chained];
  const lit = new Map(), gone = new Map(), blasts = [];
  for (let frame = 0; frame < 240; frame++) {
    step(game, 1 / 60);
    blasts.push(...game.events.filter((e) => e.type === 'explode'));
    game.events.length = 0;
    for (const b of all) {
      if (b.dying && b.lit && !lit.has(b)) lit.set(b, frame);
      if (!game.bricks.includes(b) && !gone.has(b)) gone.set(b, frame);
      // Until the wave arrives a brick still shows the number it had.
      if (b !== first && b.dying && !b.lit) assert.ok(b.was > 0 && b.dissolve < b.wave);
    }
  }
  assert.equal(gone.size, 5, 'all of them go in the end');
  // Outward from the middle: the brick itself, the one beside it, the one on
  // the corner, and last the one only the chained blast could reach.
  assert.ok(lit.get(first) < lit.get(side), 'middle before side');
  assert.ok(lit.get(side) < lit.get(corner), 'side before corner');
  assert.ok(lit.get(corner) < lit.get(chained), 'first blast before the chained one');
  assert.ok(gone.get(first) < gone.get(side) && gone.get(side) < gone.get(corner) && gone.get(corner) < gone.get(chained));
  // The chained brick goes off later, and by the time the wave needs to get there.
  assert.equal(blasts.length, 2);
  assert.ok(blasts[1].delay > blasts[0].delay + 0.1 && blasts[1].delay < 1);
  // Both waves start from the middle of the explosive brick that sent them.
  assert.ok(side.hx < -2 && side.hy === 0 && chained.hx === 0 && chained.hy < -2);
});

test('a hold keeps the field, the level and the balls for one round', () => {
  const game = bare();
  game.level = 4;
  const target = addBrick(game, 3, 4, 1);
  const others = [addBrick(game, 0, 2, 50), addBrick(game, 6, 7, 50)];
  game.launcherX = 3.5;
  assert.equal(armHalt(game), false, 'none in hand');
  game.powers.halt = 1;
  assert.equal(armHalt(game), true);
  assert.equal(armHalt(game), false, 'and it can be put back');
  assert.equal(armHalt(game), true);
  const seen = playOut(game);
  assert.ok(target.dying && seen.includes('hold') && !seen.includes('level'));
  assert.equal(game.powers.halt, 0);
  assert.equal(game.level, 4);
  assert.deepEqual(others.map((b) => b.row), [2, 7]);
  assert.equal(game.bricks.filter((b) => !b.dying).length, 2, 'no new row');
  // The round after that is an ordinary one again.
  fire(game, aimFrom(game, 0, -99));
  step(game, 1 / 60);
  assert.equal(game.balls.length + game.queue, 4, 'the same number of balls');
  while (game.phase !== 'aim' && game.phase !== 'over') step(game, 1 / 60);
  assert.equal(game.level, 5);
  assert.deepEqual(others.map((b) => b.row), [3, 8]);
});

test('a hold is only spent when chosen, and no brick holds the field any more', () => {
  const game = bare();
  game.level = 4;
  const old = addBrick(game, 0, 2, 50);
  game.powers.halt = 1;
  game.launcherX = 3.5;
  assert.ok(playOut(game).includes('level'));
  assert.equal(game.powers.halt, 1);
  assert.equal(game.level, 5);
  assert.equal(old.row, 3);

  for (let seed = 1; seed <= 60; seed++) {
    const g = createGame(19, 40, seeded(seed * 31), true);
    for (let round = 0; round < 8 && g.phase === 'aim'; round++) {
      fire(g, aimFrom(g, 0, -g.maxDrag * 0.05));
      while (g.phase !== 'aim' && g.phase !== 'over') step(g, 1 / 30);
    }
    for (const b of g.bricks) assert.ok(b.kind === null || b.kind === 'bomb');
  }
});

test('one power-up a turn', () => {
  const game = bare();
  game.level = 4;
  addBrick(game, 0, 2, 50); addBrick(game, 1, 2, 50); addBrick(game, 6, 5, 50); addBrick(game, 6, 6, 50);
  game.launcherX = 3.5;
  Object.assign(game.powers, { rainbow: 2, halt: 2, row: 2, column: 2 });
  // Rainbow balls and a hold are a choice until the shot: one puts the other back.
  assert.ok(armRainbow(game));
  assert.ok(armHalt(game));
  assert.ok(!game.armed && game.holdArmed);
  assert.ok(armRainbow(game));
  assert.ok(game.armed && !game.holdArmed);
  // A delete is the turn's power-up outright: the choice goes back, unspent,
  // and nothing else can be used after it.
  assert.ok(deleteLine(game, 'row', 2));
  assert.ok(!game.armed && !game.holdArmed);
  assert.equal(deleteLine(game, 'column', 6), false);
  assert.equal(armRainbow(game), false);
  assert.equal(armHalt(game), false);
  assert.deepEqual(game.powers, { rainbow: 2, halt: 2, row: 1, column: 2, save: 0 });
  assert.ok(playOut(game).includes('level'));
  // The next turn is a new one.
  assert.ok(armHalt(game));
  assert.ok(playOut(game).includes('hold'));
  assert.equal(game.powers.halt, 1);
  assert.ok(deleteLine(game, 'column', 6));
});

test('easier settings deal fewer bricks', () => {
  const count = (difficulty) => {
    let n = 0;
    for (let seed = 1; seed <= 400; seed++) n += createGame(7, 14, seeded(seed), true, difficulty).bricks.length;
    return n;
  };
  const hard = count('hard'), medium = count('medium'), easy = count('easy');
  // Each step down deals about 15% fewer than the one above it.
  assert.ok(Math.abs(medium / hard - 0.85) < 0.04, `medium ${medium / hard}`);
  assert.ok(Math.abs(easy / hard - 0.72) < 0.04, `easy ${easy / hard}`);
});

// playOut, but handing back the feat events themselves.
function featsOf(game) {
  fire(game, aimFrom(game, 0, -99));
  const seen = [];
  while (game.phase !== 'aim' && game.phase !== 'over') {
    step(game, 1 / 60);
    seen.push(...game.events.filter((e) => e.type === 'feat'));
    game.events.length = 0;
  }
  return seen;
}

test('clearing the newest row is a feat, and clearing the field a greater one', () => {
  // The newest row goes, an older brick stays: the row feat.
  let game = bare();
  game.level = 3;
  addBrick(game, 3, 1, 1);
  game.level = 2; addBrick(game, 0, 2, 50); game.level = 3;
  game.launcherX = 3.5;
  let seen = featsOf(game);
  assert.deepEqual(seen.map((e) => e.feat), ['row']);
  assert.deepEqual([game.rowClears, game.allClears], [1, 0]);

  // The newest row is all there is, and it goes: still only the row feat.
  game = bare();
  game.level = 3;
  addBrick(game, 3, 1, 1);
  game.launcherX = 3.5;
  seen = featsOf(game);
  assert.deepEqual(seen.map((e) => e.feat), ['row']);
  assert.ok(seen[0].row && !seen[0].all);
  assert.deepEqual([game.rowClears, game.allClears], [1, 0]);
  assert.equal(game.powers.save, 0);

  // Everything goes, older bricks too: the field feat, which counts the row
  // as well, announced once.
  game = bare();
  game.level = 3;
  addBrick(game, 3, 1, 1);
  game.level = 2; addBrick(game, 3, 2, 1); game.level = 3;
  game.hadOlder = true;
  game.launcherX = 3.5;
  seen = featsOf(game);
  assert.deepEqual(seen.map((e) => e.feat), ['all']);
  assert.ok(seen[0].row && seen[0].all);
  assert.deepEqual([game.rowClears, game.allClears], [1, 1]);

  // The newest row survives: nothing.
  game = bare();
  game.level = 3;
  addBrick(game, 3, 1, 50);
  game.launcherX = 3.5;
  assert.deepEqual(featsOf(game), []);
});

test('a round replayed under a hold cannot earn the same feat twice', () => {
  const game = bare();
  game.level = 4;
  addBrick(game, 3, 1, 1);
  game.level = 3; const old = addBrick(game, 0, 5, 1); game.level = 4;
  game.launcherX = 3.5;
  game.powers.halt = 1;
  armHalt(game);
  assert.deepEqual(featsOf(game).map((e) => e.feat), ['row']);
  assert.equal(game.level, 4, 'held');
  // The same level again, with its row already gone: no second row feat.
  game.launcherX = 6.5;
  assert.deepEqual(featsOf(game), []);
  assert.equal(game.level, 5);
  assert.equal(game.rowClears, 1);
  assert.ok(!old.dying);
});

test('a feat is given its moment before the next row comes in', () => {
  const game = bare();
  game.level = 3;
  addBrick(game, 3, 1, 1);
  game.level = 2; const old = addBrick(game, 0, 2, 50); game.level = 3;
  game.launcherX = 3.5;
  fire(game, aimFrom(game, 0, -99));
  while (game.phase === 'volley') step(game, 1 / 60);
  assert.equal(game.phase, 'cheer');
  // Nothing has moved and nothing has arrived, for as long as the cheer runs.
  let waited = 0;
  while (game.phase === 'cheer') {
    assert.equal(game.level, 3);
    assert.equal(old.row, 2);
    assert.equal(game.bricks.filter((b) => !b.dying).length, 1);
    step(game, 1 / 60);
    waited += 1 / 60;
  }
  assert.ok(Math.abs(waited - CHEER.row) < 0.05, `waited ${waited}`);
  assert.equal(game.level, 4);
  assert.equal(old.row, 3);
  assert.ok(game.bricks.some((b) => b.made === 4));
});

const held = (game) => ROW_PRIZES.reduce((n, k) => n + game.powers[k], 0);

test('clearing the newest row earns a power-up, clearing the field a save as well', () => {
  let game = bare();
  game.level = 3;
  addBrick(game, 3, 1, 1);
  game.level = 2; addBrick(game, 0, 2, 50); game.level = 3;
  game.launcherX = 3.5;
  playOut(game);
  assert.equal(held(game), 1);
  assert.equal(game.powers.save, 0);

  game = bare();
  game.level = 3;
  addBrick(game, 3, 1, 1);
  game.level = 2; addBrick(game, 3, 2, 1); game.level = 3;
  game.hadOlder = true;
  game.launcherX = 3.5;
  playOut(game);
  assert.equal(held(game), 1);
  assert.equal(game.powers.save, 1);

  // Over many row clears every prize turns up.
  const seen = new Set();
  for (let seed = 1; seed <= 40; seed++) {
    const g = createGame(7, 14, seeded(seed));
    g.bricks.length = 0; g.grid.fill(null);
    addBrick(g, 3, 1, 1); g.level = 0; addBrick(g, 0, 3, 50); g.level = 1;
    g.launcherX = 3.5;
    playOut(g);
    for (const k of ROW_PRIZES) if (g.powers[k]) seen.add(k);
  }
  assert.deepEqual([...seen].sort(), [...ROW_PRIZES].sort());
});

test('rainbow balls take two a hit, for one volley, and only when chosen', () => {
  const game = bare();
  game.level = 1;
  const brick = addBrick(game, 3, 4, 9);
  game.launcherX = 3.5;
  assert.equal(armRainbow(game), false, 'none in hand');
  game.powers.rainbow = 2;
  assert.equal(armRainbow(game), true);
  assert.equal(armRainbow(game), false, 'a second tap puts it back');
  armRainbow(game, true);
  fire(game, aimFrom(game, 0, -99));
  assert.equal(game.powers.rainbow, 1, 'one spent');
  let hits = 0;
  while (game.phase === 'volley') {
    step(game, 1 / 60);
    hits += game.events.filter((e) => e.type === 'hit').length;
    game.events.length = 0;
  }
  assert.ok(hits >= 1);
  assert.equal(brick.hits, Math.max(0, 9 - 2 * hits));
  // The next volley is an ordinary one: nothing was chosen.
  while (game.phase !== 'aim') step(game, 1 / 60);
  const before = brick.hits;
  game.launcherX = 3.5;
  fire(game, aimFrom(game, 0, -99));
  assert.equal(game.powers.rainbow, 1);
  hits = 0;
  while (game.phase === 'volley') {
    step(game, 1 / 60);
    hits += game.events.filter((e) => e.type === 'hit').length;
    game.events.length = 0;
  }
  if (!brick.dying) assert.equal(brick.hits, before - hits);
});

test('a delete takes out one whole row or column, and nothing costs nothing', () => {
  const game = bare();
  game.level = 5;
  const row = [addBrick(game, 0, 4, 50), addBrick(game, 3, 4, 50), addBrick(game, 6, 4, 50)];
  const col = [addBrick(game, 2, 2, 50), addBrick(game, 2, 7, 50)];
  const other = addBrick(game, 5, 9, 50);
  assert.equal(deleteLine(game, 'row', 4), false, 'none in hand');
  game.powers.row = 1; game.powers.column = 2;
  assert.equal(deleteLine(game, 'row', 10), false, 'an empty row');
  assert.equal(game.powers.row, 1);
  assert.equal(deleteLine(game, 'row', 4), true);
  assert.equal(game.powers.row, 0);
  assert.ok(row.every((b) => b.dying) && col.every((b) => !b.dying) && !other.dying);
  // The second delete has to wait for the next turn.
  assert.equal(deleteLine(game, 'column', 2), false);
  game.usedPower = false;
  assert.equal(deleteLine(game, 'column', 2), true);
  assert.ok(col.every((b) => b.dying) && !other.dying);
  assert.equal(game.powers.column, 1);
  // Not while the balls are in the air.
  fire(game, aimFrom(game, 0, -99));
  assert.equal(deleteLine(game, 'column', 5), false);
  assert.ok(!other.dying);
});

test('a deleted explosive brick still goes off', () => {
  const game = bare();
  game.level = 4;
  addBrick(game, 1, 4, 50, 'bomb');
  const near = addBrick(game, 2, 5, 50);
  const far = addBrick(game, 6, 8, 50);
  game.powers.row = 1;
  assert.ok(deleteLine(game, 'row', 4));
  assert.ok(near.dying && !far.dying);
  assert.deepEqual(playOut(game).filter((t) => t === 'hold' || t === 'level'), ['level']);
});

test('a delete cannot earn the row prize, but a cleared field always earns a save', () => {
  // The delete takes part of the newest row and the balls take the rest: the
  // row feat stands.
  let part = bare();
  part.level = 3;
  addBrick(part, 3, 1, 1);
  const taken = addBrick(part, 5, 1, 50);
  part.level = 2; addBrick(part, 0, 5, 50); addBrick(part, 5, 6, 50); part.level = 3;
  part.hadOlder = true;
  part.powers.column = 1;
  assert.ok(deleteLine(part, 'column', 5));
  assert.ok(taken.dying);
  part.launcherX = 3.5;
  assert.deepEqual(featsOf(part).map((e) => e.feat), ['row']);
  assert.equal(held(part), 1);

  // The same, but the balls leave some of the row standing: nothing.
  part = bare();
  part.level = 3;
  addBrick(part, 3, 1, 50);
  addBrick(part, 5, 1, 50);
  part.powers.column = 1;
  assert.ok(deleteLine(part, 'column', 5));
  part.launcherX = 3.5;
  assert.deepEqual(featsOf(part), []);

  // The delete takes all of the newest row: no row feat, though the row is gone.
  let game = bare();
  game.level = 3;
  addBrick(game, 3, 1, 50);
  game.level = 2; addBrick(game, 0, 5, 50); game.level = 3;
  game.powers.row = 1;
  assert.ok(deleteLine(game, 'row', 1));
  assert.deepEqual(featsOf(game), []);
  assert.equal(held(game), 0);

  // The delete takes an old brick, the balls take the newest row: both feats
  // stand, and the emptied field earns its save.
  game = bare();
  game.level = 3;
  addBrick(game, 3, 1, 1);
  game.level = 2; addBrick(game, 0, 5, 50); game.level = 3;
  game.powers.column = 1;
  game.hadOlder = true;
  assert.ok(deleteLine(game, 'column', 0));
  game.launcherX = 3.5;
  assert.deepEqual(featsOf(game).map((e) => e.feat), ['all']);
  assert.equal(game.powers.save, 1);
  assert.equal(held(game), 1);

  // The delete takes the newest row when that is all there is: no feat of
  // either kind, and the next row comes straight away.
  game = bare();
  game.level = 3;
  addBrick(game, 2, 1, 50);
  game.powers.row = 1;
  assert.ok(deleteLine(game, 'row', 1));
  assert.equal(game.phase, 'advance');
  assert.ok(!game.events.some((e) => e.type === 'feat'));
  assert.deepEqual([game.powers.save, held(game)], [0, 0]);
  while (game.phase !== 'aim') step(game, 1 / 60);
  assert.equal(game.level, 4);

  // The delete takes the last bricks itself, old ones among them: the field
  // is cleared on the spot, with a save and no row prize, and the next row
  // follows.
  game = bare();
  game.level = 3;
  addBrick(game, 2, 1, 50);
  game.level = 2; addBrick(game, 4, 1, 50); game.level = 3;
  game.hadOlder = true;
  game.powers.row = 1;
  assert.ok(deleteLine(game, 'row', 1));
  assert.equal(game.phase, 'cheer');
  const feat = game.events.find((e) => e.type === 'feat');
  assert.ok(feat.all && !feat.row);
  assert.equal(game.powers.save, 1);
  assert.equal(held(game), 0);
  while (game.phase !== 'aim') step(game, 1 / 60);
  assert.equal(game.level, 4);
});

test('a saved game starts again at the level it was lost on, with one row', () => {
  const game = createGame(7, 14, seeded(8), true, 'hard', 12);
  assert.equal(game.level, 12);
  assert.ok(game.bricks.length >= 1 && game.bricks.every((b) => b.row === 1 && b.hits === 12 * worth(b.kind)));
  fire(game, aimFrom(game, 0, -99));
  for (let i = 0; i < 120; i++) step(game, 1 / 60);
  assert.equal(game.balls.length + game.queue, 12);
});
