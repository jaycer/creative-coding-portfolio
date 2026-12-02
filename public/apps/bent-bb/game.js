// Bent BB: the rules and the physics, with no drawing and no DOM in it.
//
// Everything here is in grid units: one unit is one grid pitch, x runs right
// and y runs DOWN, so row 0 is the top of the field and y = rows is the floor.
// The renderer scales that to pixels; node can run the same file to play
// thousands of volleys and check that every ball comes home.
//
// The game leaves a list of what happened on `game.events` (launch, wall, hit,
// break, explode, land, feat, award, power, level, hold, over). Nothing reads it yet. It is
// there for the sounds.

export const GAP = 0.1;            // empty space between two bricks
export const BRICK = 1 - GAP;      // side of a brick
export const BALL_R = BRICK / 10;  // a ball is one fifth of a brick across
export const TRI_H = 0.5;          // height of the player triangle

const MIN_ANGLE = (8 * Math.PI) / 180; // shallowest shot, above the floor
const MIN_DRAG = 0.6;                  // a shorter drag than this is a cancel
const MIN_POWER = 0.3;                 // the gentlest shot, as a share of top speed
// There is no gravity, so nothing but the ball's own heading brings it back
// down. A bounce off a corner can leave it running almost level, rattling
// between the side walls for an age; after every brick it is given at least
// this share of its speed up or down.
const MIN_CLIMB = 0.07;
const SINK_TIME = 0.5;                 // a landed ball going under the floor
const LAUNCH_EVERY = 0.07;             // seconds between balls of a volley
const SLIDE_TIME = 0.35;               // bricks stepping down a row
const FLASH_TIME = 0.28;
const DISSOLVE_TIME = 0.5;
const BORN_TIME = 0.3;
// A new row holds about this many bricks however wide the grid is, up to 80%
// full. One ball a round is the same on every screen, so the work a round
// brings has to be too, or a wide screen is simply a harder game.
// One new brick in twenty is explosive: twice the number to get through, and
// when it goes it takes the eight bricks round it along.
const BOMB_CHANCE = 0.05;
// A blast is one wave running out from the middle of the explosive brick,
// through it and the eight round it. The picture dissolves a brick in a wave
// that takes WAVE of the dissolve to cross half a brick; a blast runs at
// BLAST_RATE of the usual pace, slow enough to watch it travel. An explosive
// brick caught in it goes off when the wave gets to its own middle.
const WAVE = 0.14;
const BLAST_RATE = 0.6;
// How many times the level's number each kind of brick carries.
export function worth(kind) {
  return kind === 'bomb' ? 2 : 1;
}
// A feat is given its moment: the round waits, with the field as the volley
// left it, before anything steps down or the next row comes in. The moment is
// two banners long, one for the feat and one for what it earned.
export const BANNER = 1.3;
export const CHEER = { row: 2 * BANNER, all: 2 * BANNER };
// The power-ups. Clearing the newest row earns one of the first four, picked
// at random; clearing the field earns a save. Rainbow balls take two off a
// brick with every hit for one volley. The two deletes take out a whole row or
// column of the player's choosing. A hold keeps the field still for the round
// it is chosen for: nothing steps down, no row arrives, the level and the ball
// count stay as they are, and the player gets another go at what is there. A
// save is never spent by hand: it is what lets the next game start at the
// level this one was lost on.
export const ROW_PRIZES = ['rainbow', 'row', 'column', 'halt'];
const DELETE_STAGGER = 0.04;           // each brick of a deleted line goes a beat later
// How full a new row is, against the hardest setting.
export const DIFFICULTY = { hard: 1, medium: 0.85, easy: 0.72 };
const ROW_BRICKS = 6.5;
const ROW_FILL = 0.8;
// A long volley speeds up, so a ball caught between the ceiling and a 60-hit
// brick does not hold the round for a minute.
const HURRY_AFTER = 10;
const HURRY_RAMP = 8;
const HURRY_MAX = 4;

// The field is the same grid on every screen: 7 across and 11 down. The top
// row is left clear, which leaves ten for the bricks to come down through,
// the last of them the player's. The cell is what scales.
export const COLS = 7;
export const ROWS = 11;

// `level` above 1 starts a game where a saved one was lost: that level, that
// many balls, and one row of that level's bricks.
export function createGame(cols = COLS, rows = ROWS, rng = Math.random, gravity = false, difficulty = 'hard', level = 1) {
  // Top speed crosses the field in about half a second. A ball keeps the speed
  // it was fired at until it reaches the floor.
  const vmax = 1.8 * rows;
  const game = {
    cols, rows, rng,
    difficulty,
    density: DIFFICULTY[difficulty] || 1,
    vmax,
    maxDrag: rows * 0.5,
    gravity: 0,
    level,
    touched: false, // a shot has been fired or a power-up spent
    phase: 'aim', // aim | volley | cheer | advance | over
    cheer: 0,     // seconds of a feat's moment still to run
    bricks: [],
    grid: new Array(cols * rows).fill(null),
    balls: [],
    launcherX: cols / 2,
    nextX: null,
    queue: 0,
    launchClock: 0,
    shot: null,
    volleyTime: 0,
    slide: 0,
    slideFrom: cols / 2,
    lost: false,
    halted: false,  // a hold was spent on this round
    holding: false, // the round is turning over with the field held still
    // The two feats, and the level each was last done on, so that a round
    // replayed under a hold cannot earn the same one twice.
    rowClears: 0, rowClearedAt: 0,
    allClears: 0, allClearedAt: 0,
    // The row feat does not count on a level where a delete finished off the
    // newest row by itself: one power-up cannot pay for the next. A delete
    // that only takes some of the row leaves the feat there to be earned by
    // clearing the rest. A cleared field counts however it was cleared.
    rowSpoiledAt: 0,
    // Whether the round began with anything older than its newest row. When
    // it did not, clearing that row is the row feat and nothing more.
    hadOlder: false,
    powers: { rainbow: 0, row: 0, column: 0, halt: 0, save: 0 },
    armed: false,   // rainbow balls are chosen for the next volley
    holdArmed: false, // a hold is chosen for the round about to be played
    // One power-up a turn. Rainbow balls and a hold are choices until the
    // shot is fired, and choosing one puts the other back. A delete is spent
    // on the spot, and after it nothing else can be used until the next turn.
    usedPower: false,
    rainbow: false, // the volley in the air is a rainbow one
    events: [],
  };
  spawnRow(game);
  setGravity(game, gravity);
  return game;
}

// The two ways a ball comes back. With gravity off it flies straight at the
// speed it was fired and is only ever turned by what it hits. With gravity on
// it is pulled down the whole way: the pull is set against top speed so that a
// full-power shot straight up would climb 2.2 fields, and a half-power one
// does not reach the ceiling at all. It can be switched in the middle of a
// volley; the balls in the air carry on from where they are under the new rule.
export function setGravity(game, on) {
  game.gravity = on ? (game.vmax * game.vmax) / (2 * 2.2 * game.rows) : 0;
  if (!on) for (const ball of game.balls) if (ball.state === 'flying') keepClimbing(ball);
}

// With no gravity nothing but the ball's own heading brings it down, so it is
// never left running level: it keeps at least MIN_CLIMB of its speed up or down.
function keepClimbing(ball) {
  const speed = Math.hypot(ball.vx, ball.vy), least = speed * MIN_CLIMB;
  if (Math.abs(ball.vy) >= least) return;
  ball.vy = ball.vy < 0 ? -least : least;
  ball.vx = (ball.vx < 0 ? -1 : 1) * Math.sqrt(speed * speed - least * least);
}

function spawnRow(game) {
  const { cols, rng } = game;
  const filled = [];
  const fill = Math.min(ROW_FILL, ROW_BRICKS / cols) * game.density;
  for (let c = 0; c < cols; c++) filled.push(rng() < fill);
  // Never an empty row and never a wall.
  if (!filled.includes(true)) filled[Math.floor(rng() * cols)] = true;
  if (!filled.includes(false)) filled[Math.floor(rng() * cols)] = false;
  for (let c = 0; c < cols; c++) {
    if (!filled[c]) continue;
    const kind = rng() < BOMB_CHANCE ? 'bomb' : null;
    addBrick(game, c, 1, game.level * worth(kind), kind);
  }
  regrid(game);
}

export function addBrick(game, col, row, hits, kind = null) {
  const brick = {
    col, row, hits, kind, // kind: null or 'bomb'
    made: game.level, // the round it arrived in
    flash: 0, hx: 0, hy: 0,
    dying: false, killer: null, leaving: false, dissolve: 0,
    // How a dying brick goes: how fast, the point of the dissolve at which
    // the wave reaches it and the point at which nothing is left, whether it
    // has flashed yet, and the number it showed until the wave got there.
    rate: 1, wave: 0, ends: 1, lit: true, was: 0,
    born: 0, seed: game.rng(),
  };
  game.bricks.push(brick);
  game.grid[row * game.cols + col] = brick;
  return brick;
}

function regrid(game) {
  game.grid.fill(null);
  for (const b of game.bricks) {
    if (!b.dying) game.grid[b.row * game.cols + b.col] = b;
  }
}

// Where the balls leave from: the tip of the triangle.
export function muzzle(game) {
  return { x: game.launcherX, y: game.rows - TRI_H - BALL_R };
}

// Turn a drag (pointer minus muzzle, in grid units) into a shot. Direction is
// the direction of the drag; force is how far it was pulled, up to maxDrag.
// Returns null for a drag too short to mean anything.
export function aimFrom(game, dx, dy) {
  const dist = Math.hypot(dx, dy);
  if (dist < MIN_DRAG) return null;
  let angle = Math.atan2(-dy, dx); // 0 is right, PI/2 is straight up
  if (angle < MIN_ANGLE) angle = angle > -Math.PI / 2 ? MIN_ANGLE : Math.PI - MIN_ANGLE;
  else if (angle > Math.PI - MIN_ANGLE) angle = Math.PI - MIN_ANGLE;
  const reach = Math.min(dist, game.maxDrag);
  const power = reach / game.maxDrag;
  // Under gravity force is height, so it runs all the way down to nothing.
  // Without it force is only speed, and a crawl is no use to anyone.
  const speed = game.vmax * (game.gravity ? power : MIN_POWER + (1 - MIN_POWER) * power);
  return {
    vx: Math.cos(angle) * speed,
    vy: -Math.sin(angle) * speed,
    power, angle,
    hx: Math.cos(angle) * reach, // where the drag handle sits, from the muzzle
    hy: -Math.sin(angle) * reach,
  };
}

export function fire(game, shot) {
  if (game.phase !== 'aim' || !shot) return false;
  game.phase = 'volley';
  game.touched = true;
  game.rainbow = game.armed && game.powers.rainbow > 0;
  if (game.rainbow) {
    game.powers.rainbow -= 1;
    game.events.push({ type: 'power', power: 'rainbow' });
  }
  game.armed = false;
  game.halted = game.holdArmed && game.powers.halt > 0;
  if (game.halted) {
    game.powers.halt -= 1;
    game.events.push({ type: 'power', power: 'halt' });
  }
  game.holdArmed = false;
  game.shot = shot;
  game.queue = game.level;
  game.launchClock = 0;
  game.nextX = null;
  game.volleyTime = 0;
  game.balls = [];
  return true;
}

// One move of one ball over time h. Walls, ceiling and
// bricks are perfectly elastic; only the floor takes a ball. It always gets
// there: it is never allowed to run level, and every brick it could keep
// bouncing off loses a number each time.
// Returns 'floor' when it lands, 'brick' when a ghost (the aim preview) touches
// one, otherwise nothing.
function moveBall(game, ball, h, ghost) {
  const { cols, rows, grid } = game;
  const R = BALL_R;
  ball.x += ball.vx * h;
  ball.y += ball.vy * h + 0.5 * game.gravity * h * h;
  ball.vy += game.gravity * h;

  if (ball.x < R) { ball.x = R; ball.vx = Math.abs(ball.vx); if (!ghost) game.events.push({ type: 'wall', x: ball.x, y: ball.y }); }
  else if (ball.x > cols - R) { ball.x = cols - R; ball.vx = -Math.abs(ball.vx); if (!ghost) game.events.push({ type: 'wall', x: ball.x, y: ball.y }); }
  if (ball.y < R) { ball.y = R; ball.vy = Math.abs(ball.vy); if (!ghost) game.events.push({ type: 'wall', x: ball.x, y: ball.y }); }
  if (ball.y >= rows - R && ball.vy > 0) { ball.y = rows - R; return 'floor'; }

  // Deepest overlap first. Along a flat run of bricks the ball overlaps the
  // face of one and the corner of its neighbor at once; settling the face
  // first leaves nothing of the corner, so a seam never kicks a ball sideways.
  for (let pass = 0; pass < 3; pass++) {
    const c0 = Math.max(0, Math.floor(ball.x - R)), c1 = Math.min(cols - 1, Math.floor(ball.x + R));
    const r0 = Math.max(0, Math.floor(ball.y - R)), r1 = Math.min(rows - 1, Math.floor(ball.y + R));
    let best = null, bestPen = 0, bnx = 0, bny = 0, bcx = 0, bcy = 0;
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        const brick = grid[r * cols + c];
        if (!brick) continue;
        const x0 = c + GAP / 2, x1 = c + 1 - GAP / 2, y0 = r + GAP / 2, y1 = r + 1 - GAP / 2;
        const cx = Math.min(x1, Math.max(x0, ball.x)), cy = Math.min(y1, Math.max(y0, ball.y));
        const dx = ball.x - cx, dy = ball.y - cy;
        const d2 = dx * dx + dy * dy;
        if (d2 >= R * R) continue;
        let nx, ny, pen;
        if (d2 > 1e-12) {
          // Outside the box: the normal runs from the nearest point of the
          // brick to the ball. On a face that is square to the face; off a
          // corner it is whatever angle the ball came in at.
          const d = Math.sqrt(d2);
          nx = dx / d; ny = dy / d; pen = R - d;
        } else {
          // Center inside the box (only a very deep step gets here): leave by
          // the nearest face.
          const l = ball.x - x0, rt = x1 - ball.x, t = ball.y - y0, bt = y1 - ball.y;
          const m = Math.min(l, rt, t, bt);
          nx = 0; ny = 0;
          if (m === l) nx = -1; else if (m === rt) nx = 1; else if (m === t) ny = -1; else ny = 1;
          pen = m + R;
        }
        if (pen > bestPen) { best = brick; bestPen = pen; bnx = nx; bny = ny; bcx = cx; bcy = cy; }
      }
    }
    if (!best) break;
    if (ghost) return 'brick';
    ball.x += bnx * bestPen;
    ball.y += bny * bestPen;
    const vn = ball.vx * bnx + ball.vy * bny;
    if (vn < 0) {
      ball.vx -= 2 * vn * bnx;
      ball.vy -= 2 * vn * bny;
      if (!game.gravity) keepClimbing(ball);
      strike(game, best, ball, bcx, bcy);
    }
  }
  return null;
}

function strike(game, brick, ball, cx, cy) {
  brick.hits -= game.rainbow ? 2 : 1;
  brick.flash = 1;
  // Where on the brick it was struck, -1..1 each way. The ripple and the
  // dissolve both start from here.
  brick.hx = (cx - (brick.col + 0.5)) / (BRICK / 2);
  brick.hy = (cy - (brick.row + 0.5)) / (BRICK / 2);
  game.events.push({ type: 'hit', x: cx, y: cy, hits: Math.max(0, brick.hits) });
  if (brick.hits <= 0) destroy(game, brick, ball, 0);
}

// Take a brick out of play. One finished by a ball stays drawn until that ball
// has left its surface, then dissolves from where it was struck. One taken any
// other way has no ball to wait for: it goes `delay` seconds from now, in a
// wave from wherever its hx, hy say, which may be a point well outside it.
function kill(game, brick, ball, delay = 0, rate = 1) {
  brick.was = ball ? 0 : brick.hits;
  brick.hits = 0;
  brick.dying = true;
  game.grid[brick.row * game.cols + brick.col] = null;
  if (ball) brick.killer = ball;
  else {
    brick.leaving = true;
    brick.rate = rate;
    brick.dissolve = (-delay * rate) / DISSOLVE_TIME;
    brick.flash = 0;
    brick.lit = false;
    // hx, hy are in half bricks from its middle. The wave reaches the nearest
    // point of the brick first and has to get to the farthest corner, and the
    // small squares there need their time to go, before it can be dropped.
    const ax = Math.abs(brick.hx), ay = Math.abs(brick.hy);
    brick.wave = WAVE * Math.hypot(Math.max(0, ax - 1), Math.max(0, ay - 1));
    brick.ends = Math.max(1, WAVE * Math.hypot(ax + 1, ay + 1) + 0.6);
  }
  game.events.push({ type: 'break', x: brick.col + 0.5, y: brick.row + 0.5 });
}

// Destroy a brick. An explosive one takes the eight round it along, and any
// of those that are explosive do the same in turn. The whole of it radiates:
// every brick a blast takes dissolves in one wave from the middle of the
// explosive brick that took it, that brick included, and a chained one goes
// off only when the wave has reached its middle. They go off in the order the
// wave gets to them, so a brick between two belongs to the nearer in time.
function destroy(game, brick, ball, delay = 0) {
  if (brick.kind !== 'bomb') { kill(game, brick, ball, delay); return; }
  brick.hx = 0; brick.hy = 0;
  kill(game, brick, null, delay, BLAST_RATE);
  // Seconds for the wave to cross one cell.
  const perCell = (WAVE * DISSOLVE_TIME) / (BRICK / 2) / BLAST_RATE;
  const fuse = [{ bomb: brick, at: delay }];
  while (fuse.length) {
    fuse.sort((p, q) => p.at - q.at);
    const { bomb, at } = fuse.shift();
    game.events.push({ type: 'explode', x: bomb.col + 0.5, y: bomb.row + 0.5, delay: at });
    for (let dr = -1; dr <= 1; dr++) {
      for (let dc = -1; dc <= 1; dc++) {
        const c = bomb.col + dc, r = bomb.row + dr;
        if ((!dc && !dr) || c < 0 || c >= game.cols || r < 0 || r >= game.rows) continue;
        const near = game.grid[r * game.cols + c];
        if (!near) continue;
        near.hx = -dc / (BRICK / 2);
        near.hy = -dr / (BRICK / 2);
        kill(game, near, null, at, BLAST_RATE);
        if (near.kind === 'bomb') fuse.push({ bomb: near, at: at + Math.hypot(dc, dr) * perCell });
      }
    }
  }
}

function hasLeft(brick, ball) {
  if (!ball || ball.state !== 'flying') return true;
  const x0 = brick.col + GAP / 2, x1 = brick.col + 1 - GAP / 2;
  const y0 = brick.row + GAP / 2, y1 = brick.row + 1 - GAP / 2;
  const dx = ball.x - Math.min(x1, Math.max(x0, ball.x));
  const dy = ball.y - Math.min(y1, Math.max(y0, ball.y));
  return Math.hypot(dx, dy) > BALL_R * 1.25;
}

function substeps(game, ball, dt) {
  const speed = Math.hypot(ball.vx, ball.vy) + game.gravity * dt;
  return Math.max(1, Math.ceil((speed * dt) / (BALL_R * 0.5)));
}

// How much faster than real time the volley is running right now.
export function hurry(game) {
  if (game.phase !== 'volley') return 1;
  const over = (game.volleyTime - HURRY_AFTER) / HURRY_RAMP;
  return 1 + (HURRY_MAX - 1) * Math.min(1, Math.max(0, over));
}

export function step(game, dt) {
  for (let i = game.bricks.length - 1; i >= 0; i--) {
    const b = game.bricks[i];
    if (b.flash > 0) b.flash = Math.max(0, b.flash - dt / FLASH_TIME);
    if (b.born < 1) b.born = Math.min(1, b.born + dt / BORN_TIME);
    if (!b.dying) continue;
    if (!b.leaving) {
      if (hasLeft(b, b.killer)) { b.leaving = true; b.killer = null; }
    } else {
      b.dissolve += (dt * b.rate) / DISSOLVE_TIME;
      if (!b.lit && b.dissolve >= b.wave) { b.lit = true; b.flash = 1; }
      if (b.dissolve >= b.ends) game.bricks.splice(i, 1);
    }
  }

  if (game.phase === 'volley') {
    game.volleyTime += dt;
    const t = dt * hurry(game);

    game.launchClock -= t;
    while (game.queue > 0 && game.launchClock <= 0) {
      const m = muzzle(game);
      game.balls.push({ x: m.x, y: m.y, vx: game.shot.vx, vy: game.shot.vy, state: 'flying' });
      game.queue -= 1;
      game.launchClock += LAUNCH_EVERY;
      game.events.push({ type: 'launch', x: m.x, y: m.y });
    }

    let home = 0;
    for (const ball of game.balls) {
      if (ball.state === 'flying') {
        const n = substeps(game, ball, t);
        const h = t / n;
        for (let i = 0; i < n; i++) {
          if (moveBall(game, ball, h, false) === 'floor') {
            // It goes under: straight down through the floor, slowly, and
            // is gone for the round.
            ball.state = 'sinking';
            ball.vx = 0; ball.vy = (BALL_R * 2.4) / SINK_TIME;
            // The first ball down decides where the next volley leaves from.
            if (game.nextX === null) {
              game.nextX = Math.min(game.cols - 0.5, Math.max(0.5, ball.x));
            }
            game.events.push({ type: 'land', x: ball.x, y: ball.y });
            break;
          }
        }
      } else if (ball.state === 'sinking') {
        ball.y += ball.vy * t;
        if (ball.y > game.rows + BALL_R * 1.2) ball.state = 'home';
      }
      if (ball.state === 'home') home += 1;
    }

    if (game.queue === 0 && home === game.balls.length) {
      game.balls = [];
      game.rainbow = false;
      const feat = feats(game);
      if (feat) { game.phase = 'cheer'; game.cheer = CHEER[feat]; } else advance(game);
    }
  } else if (game.phase === 'cheer') {
    game.cheer -= dt;
    if (game.cheer <= 0) advance(game);
  } else if (game.phase === 'advance') {
    game.slide = Math.max(0, game.slide - dt / SLIDE_TIME);
    const k = 1 - game.slide;
    game.launcherX = game.slideFrom + (game.nextX - game.slideFrom) * k * k * (3 - 2 * k);
    if (game.slide === 0) {
      game.launcherX = game.nextX;
      game.phase = game.lost ? 'over' : 'aim';
      if (game.lost) game.events.push({ type: 'over', level: game.level });
    }
  }
}

// The round is over: one more ball, every brick down a row, a new row on top.
// Unless a hold was spent on it, in which case nothing moves and nothing is added.
function advance(game) {
  // A hold is another go at the bricks, so an empty field moves on regardless.
  game.holding = game.halted && game.bricks.some((b) => !b.dying);
  game.halted = false;
  if (!game.holding) {
    game.level += 1;
    for (const b of game.bricks) if (!b.dying) b.row += 1;
    spawnRow(game);
    // A brick in the player's row ends the game.
    game.lost = game.bricks.some((b) => !b.dying && b.row >= game.rows - 1);
  }
  game.usedPower = false;
  game.hadOlder = game.bricks.some((b) => !b.dying && b.made !== game.level);
  if (game.nextX === null) game.nextX = game.launcherX;
  game.slideFrom = game.launcherX;
  game.slide = 1;
  game.phase = 'advance';
  game.events.push({ type: game.holding ? 'hold' : 'level', level: game.level });
}

// What the volley just played achieved, judged before anything moves. Clearing
// the field is the greater feat and includes the lesser: both are counted, but
// only the greater is announced. A field that held nothing but its newest row
// is not a field cleared: that is the row feat alone. Returns 'all', 'row' or
// nothing.
function feats(game) {
  const live = game.bricks.filter((b) => !b.dying);
  const row = !live.some((b) => b.made === game.level)
    && game.rowClearedAt !== game.level && game.rowSpoiledAt !== game.level;
  const all = live.length === 0 && game.hadOlder
    && game.allClearedAt !== game.level;
  if (row) { game.rowClears += 1; game.rowClearedAt = game.level; }
  if (all) { game.allClears += 1; game.allClearedAt = game.level; }
  if (!row && !all) return null;
  const feat = all ? 'all' : 'row';
  game.events.push({ type: 'feat', feat, row, all, level: game.level });
  if (row) award(game, ROW_PRIZES[Math.floor(game.rng() * ROW_PRIZES.length)]);
  if (all) award(game, 'save');
  return feat;
}

function award(game, power) {
  game.powers[power] += 1;
  game.events.push({ type: 'award', power });
}

// Choose, or put back, a hold for the round about to be played.
export function armHalt(game, on = !game.holdArmed) {
  game.holdArmed = !!on && game.phase === 'aim' && !game.usedPower && game.powers.halt > 0;
  if (game.holdArmed) game.armed = false;
  return game.holdArmed;
}

// Choose, or put back, rainbow balls for the next volley.
export function armRainbow(game, on = !game.armed) {
  game.armed = !!on && game.phase === 'aim' && !game.usedPower && game.powers.rainbow > 0;
  if (game.armed) game.holdArmed = false;
  return game.armed;
}

// Spend a delete on row or column `index`. Only between volleys, only with
// one in hand, only as the turn's one power-up (it puts back rainbow balls or
// a hold that had been chosen), and only on a line with something in it: an empty line costs
// nothing and returns false. The bricks go one after another along the line;
// explosive ones take their neighbors, the same as if a ball had done it.
export function deleteLine(game, kind, index) {
  if (game.phase !== 'aim' || game.usedPower || (kind !== 'row' && kind !== 'column') || !(game.powers[kind] > 0)) return false;
  const line = game.bricks
    .filter((b) => !b.dying && (kind === 'row' ? b.row : b.col) === index)
    .sort((p, q) => (kind === 'row' ? p.col - q.col : p.row - q.row));
  if (!line.length) return false;
  const newest = () => game.bricks.filter((b) => !b.dying && b.made === game.level).length;
  const before = newest();
  game.powers[kind] -= 1;
  game.usedPower = true;
  game.armed = false;
  game.holdArmed = false;
  game.touched = true;
  game.events.push({ type: 'power', power: kind, index });
  line.forEach((brick, i) => {
    if (brick.dying) return; // a blast further up the line got here first
    brick.hx = kind === 'row' ? -1 : 0;
    brick.hy = kind === 'row' ? 0 : -1;
    destroy(game, brick, null, i * DELETE_STAGGER);
  });
  if (before > 0 && newest() === 0) game.rowSpoiledAt = game.level;
  // Nothing left to shoot at: the round is over here and now. A field
  // cleared this way is a feat however the last bricks went.
  if (!game.bricks.some((b) => !b.dying)) {
    const feat = feats(game);
    if (feat) { game.phase = 'cheer'; game.cheer = CHEER[feat]; } else advance(game);
  }
  return true;
}

// The first stretch of a shot, for the aim preview: points at equal intervals
// of time, so their spacing shows the force. It stops at the first brick.
export function trace(game, shot, count = 26, every = 0.03) {
  const m = muzzle(game);
  const ghost = { x: m.x, y: m.y, vx: shot.vx, vy: shot.vy, state: 'flying' };
  const points = [];
  for (let i = 0; i < count; i++) {
    const n = substeps(game, ghost, every);
    const h = every / n;
    for (let k = 0; k < n; k++) {
      if (moveBall(game, ghost, h, true)) return points;
    }
    points.push(ghost.x, ghost.y);
  }
  return points;
}
