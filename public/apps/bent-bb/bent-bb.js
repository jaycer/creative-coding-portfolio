// Bent BB: the picture and the hands. The rules live in game.js.
//
// The field (bricks, their numbers, balls, the triangle, the aim) is one WebGL
// canvas. The frame round it, the score under it and every sheet are DOM,
// placed by layout() over the rectangle the field was given.

import {
  createGame, gridFor, aimFrom, fire, step, trace, muzzle, setGravity, worth, DIFFICULTY, CHEER,
  BRICK, GAP, BALL_R, TRI_H,
} from './game.js';

const $ = (id) => document.getElementById(id);
const canvas = $('field');
const frameEl = $('frame');
const hudEl = $('hud');
const hintEl = $('hint');
const levelEl = $('level');
const bannerEl = $('banner');
const BEST_KEY = 'bent-bb:best';
const GRAVITY_KEY = 'bent-bb:gravity';
const DIFFICULTY_KEY = 'bent-bb:difficulty';
const MONO = getComputedStyle(document.documentElement).getPropertyValue('--mono').trim() || 'monospace';
const BG = [0x2b / 255, 0x2b / 255, 0x2e / 255];

const gl = canvas.getContext('webgl', { antialias: true, alpha: false });

// --- shaders ---------------------------------------------------------------
// Everything is given in CSS pixels from the top left and drawn premultiplied.

const HEAD = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
`;
const TO_CLIP = `
  vec2 c = a_pos / u_res * 2.0 - 1.0;
  gl_Position = vec4(c.x, -c.y, 0.0, 1.0);
`;

// A brick: a fill in its own hue, a thin border in a lighter tint of it (two,
// one inside the other, on an explosive brick; dashed on a halt brick), a
// ripple from where it was last struck, and the dissolve. The dissolve breaks the brick into a 6 by 6 of small
// squares that shrink to nothing in a wave spreading from the last strike.
const BRICK_VS = `
attribute vec2 a_pos; attribute vec2 a_uv; attribute vec4 a_fx; attribute vec3 a_misc; attribute vec3 a_tint; attribute vec3 a_edge;
uniform vec2 u_res;
varying vec2 v_uv; varying vec4 v_fx; varying vec3 v_misc; varying vec3 v_tint; varying vec3 v_edge;
void main() { v_uv = a_uv; v_fx = a_fx; v_misc = a_misc; v_tint = a_tint; v_edge = a_edge; ${TO_CLIP} }`;
const BRICK_FS = `${HEAD}
varying vec2 v_uv; varying vec4 v_fx; varying vec3 v_misc; varying vec3 v_tint; varying vec3 v_edge;
uniform float u_bw;  // border width, in uv (the brick is -1..1)
uniform float u_aa;  // one device pixel, in uv
uniform float u_fade; // the whole field's alpha, for the game-over pulse
float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
void main() {
  vec2 uv = v_uv;
  float flash = v_fx.x, gone = v_fx.y;
  vec2 hit = v_fx.zw;
  float edge = 1.0 - max(abs(uv.x), abs(uv.y));
  float border = 1.0 - smoothstep(u_bw - u_aa * 0.5, u_bw + u_aa * 0.5, edge);
  float ring = (1.0 - flash) * 2.4;
  float ripple = smoothstep(0.16, 0.0, abs(distance(uv, hit) - ring)) * flash;
  vec3 col = v_tint + vec3(ripple * 0.5 + flash * 0.08);
  // The second line of an explosive brick, two border widths in from the first.
  float inner = smoothstep(u_bw * 3.0 - u_aa * 0.5, u_bw * 3.0 + u_aa * 0.5, edge)
    * (1.0 - smoothstep(u_bw * 4.0 - u_aa * 0.5, u_bw * 4.0 + u_aa * 0.5, edge));
  // misc.z is the kind: 0 plain, 1 explosive, 2 halt, 3 a piece of the row
  // banner, which has no border at all. A halt brick's border is broken into
  // dashes, three gaps a side, meeting whole at the corners.
  float bomb = 1.0 - step(0.5, abs(v_misc.z - 1.0));
  float halt = 1.0 - step(0.5, abs(v_misc.z - 2.0));
  border *= 1.0 - step(2.5, v_misc.z);
  float along = abs(uv.x) > abs(uv.y) ? uv.y : uv.x;
  float dash = smoothstep(-u_aa * 8.0, u_aa * 8.0, -cos(along * 9.42478));
  border *= mix(1.0, dash, halt);
  col = mix(col, v_edge, max(border, inner * bomb));
  float a = 1.0;
  if (gone > 0.0) {
    const float N = 6.0;
    vec2 g = (uv * 0.5 + 0.5) * N;
    vec2 id = min(floor(g), N - 1.0);
    vec2 f = g - id - 0.5;
    vec2 center = (id + 0.5) / N * 2.0 - 1.0;
    float delay = distance(center, hit) * 0.28 + hash(id + v_misc.x * 17.0) * 0.2;
    float p = clamp(gone * 2.0 - delay, 0.0, 1.0);
    p = p * p * (3.0 - 2.0 * p);
    float aa = u_aa * N * 0.5;
    float lw = u_bw * N * 0.5;
    float size = mix(0.5 + aa, 0.0, p);
    float m = max(abs(f.x), abs(f.y));
    a = 1.0 - smoothstep(size - aa, size, m);
    float line = smoothstep(size - lw - aa, size - lw, m) * min(1.0, p * 6.0);
    col = mix(col, v_edge, line);
  }
  a *= v_misc.y * u_fade;
  gl_FragColor = vec4(col * a, a);
}`;

// The numbers: quads out of a digit atlas drawn from the page's own font.
const TEXT_VS = `
attribute vec2 a_pos; attribute vec2 a_uv; attribute vec4 a_col;
uniform vec2 u_res;
varying vec2 v_uv; varying vec4 v_col;
void main() { v_uv = a_uv; v_col = a_col; ${TO_CLIP} }`;
const TEXT_FS = `${HEAD}
varying vec2 v_uv; varying vec4 v_col;
uniform sampler2D u_tex;
void main() { gl_FragColor = texture2D(u_tex, v_uv).a * vec4(v_col.rgb, 1.0) * v_col.a; }`;

// Balls, their trails, the aim dots and the drag handle are all one shape: a
// capsule from a to b, which is a disc when a and b are the same point. It can
// taper and fade toward a (a trail) or be drawn as an outline (the handle).
const SHAPE_VS = `
attribute vec2 a_pos; attribute vec4 a_ab; attribute vec4 a_shape; attribute vec4 a_col;
uniform vec2 u_res;
varying vec2 v_p; varying vec4 v_ab; varying vec4 v_shape; varying vec4 v_col;
void main() { v_p = a_pos; v_ab = a_ab; v_shape = a_shape; v_col = a_col; ${TO_CLIP} }`;
const SHAPE_FS = `${HEAD}
varying vec2 v_p; varying vec4 v_ab; varying vec4 v_shape; varying vec4 v_col;
uniform float u_dpr;
void main() {
  // shape: radius at b, radius scale at a, alpha at a, stroke width (0 = solid)
  vec2 pa = v_p - v_ab.xy, ba = v_ab.zw - v_ab.xy;
  float len2 = dot(ba, ba);
  float h = len2 > 0.0 ? clamp(dot(pa, ba) / len2, 0.0, 1.0) : 1.0;
  float d = length(pa - ba * h) - v_shape.x * mix(v_shape.y, 1.0, h);
  if (v_shape.w > 0.0) d = abs(d + v_shape.w * 0.5) - v_shape.w * 0.5;
  float a = clamp(0.5 - d * u_dpr, 0.0, 1.0) * mix(v_shape.z, v_col.a, h);
  gl_FragColor = vec4(v_col.rgb * a, a);
}`;

const FLAT_VS = `
attribute vec2 a_pos;
uniform vec2 u_res;
void main() { ${TO_CLIP} }`;
const FLAT_FS = `${HEAD}
uniform vec4 u_color;
void main() { gl_FragColor = u_color; }`;

function program(vs, fs, attribs) {
  const make = (type, src) => {
    const s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
    return s;
  };
  const p = gl.createProgram();
  gl.attachShader(p, make(gl.VERTEX_SHADER, vs));
  gl.attachShader(p, make(gl.FRAGMENT_SHADER, fs));
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
  let stride = 0;
  for (const [, size] of attribs) stride += size;
  let offset = 0;
  const layout = attribs.map(([name, size]) => {
    const a = { loc: gl.getAttribLocation(p, name), size, offset };
    offset += size;
    return a;
  });
  const uniforms = {};
  const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
  for (let i = 0; i < n; i++) {
    const name = gl.getActiveUniform(p, i).name;
    uniforms[name] = gl.getUniformLocation(p, name);
  }
  return { p, stride, layout, uniforms, buffer: gl.createBuffer(), data: new Float32Array(stride * 6 * 64), count: 0 };
}

// Add one vertex to a program's batch.
function vert(prog, ...values) {
  if (prog.count + prog.stride > prog.data.length) {
    const bigger = new Float32Array(prog.data.length * 2);
    bigger.set(prog.data);
    prog.data = bigger;
  }
  prog.data.set(values, prog.count);
  prog.count += prog.stride;
}

// Add an axis-aligned quad. `per` gives the values that differ per corner
// (called with 0..1 across and down); `rest` is the same on all six vertices.
function quad(prog, x0, y0, x1, y1, per, rest) {
  for (const [u, v] of [[0, 0], [1, 0], [0, 1], [1, 0], [1, 1], [0, 1]]) {
    vert(prog, x0 + (x1 - x0) * u, y0 + (y1 - y0) * v, ...per(u, v), ...rest);
  }
}

function flush(prog, mode = gl.TRIANGLES) {
  if (!prog.count) return;
  gl.useProgram(prog.p);
  gl.bindBuffer(gl.ARRAY_BUFFER, prog.buffer);
  gl.bufferData(gl.ARRAY_BUFFER, prog.data.subarray(0, prog.count), gl.DYNAMIC_DRAW);
  for (const a of prog.layout) {
    gl.enableVertexAttribArray(a.loc);
    gl.vertexAttribPointer(a.loc, a.size, gl.FLOAT, false, prog.stride * 4, a.offset * 4);
  }
  gl.uniform2f(prog.uniforms.u_res, view.w, view.h);
  gl.drawArrays(mode, 0, prog.count / prog.stride);
  for (const a of prog.layout) gl.disableVertexAttribArray(a.loc);
  prog.count = 0;
}

let bricksP, textP, shapeP, flatP, atlasTex;
if (gl) {
  bricksP = program(BRICK_VS, BRICK_FS, [['a_pos', 2], ['a_uv', 2], ['a_fx', 4], ['a_misc', 3], ['a_tint', 3], ['a_edge', 3]]);
  textP = program(TEXT_VS, TEXT_FS, [['a_pos', 2], ['a_uv', 2], ['a_col', 4]]);
  shapeP = program(SHAPE_VS, SHAPE_FS, [['a_pos', 2], ['a_ab', 4], ['a_shape', 4], ['a_col', 4]]);
  flatP = program(FLAT_VS, FLAT_FS, [['a_pos', 2]]);
  atlasTex = gl.createTexture();
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
} else {
  $('nogl').hidden = false;
}

// --- layout ----------------------------------------------------------------

const view = { w: 0, h: 0, dpr: 1 };
// Where the field is on the page, in CSS pixels, and how big a grid unit is.
const field = { x: 0, y: 0, w: 0, h: 0, cell: 1 };
// The digit atlas: ten glyphs in a row, each `gw` by `gh` device pixels.
const atlas = { gw: 1, gh: 1, px: 0 };

let game = null;

// The two settings: whether the balls are pulled down or fly straight, and how
// full the rows are. Both are kept between visits. Both belong to a whole
// game: they can be changed before its first shot or after it is lost, and
// are locked in between.
const gravityEl = $('gravity');
const difficultyEls = [...document.querySelectorAll('input[name="difficulty"]')];
gravityEl.checked = true;
let difficulty = 'hard';
try {
  gravityEl.checked = localStorage.getItem(GRAVITY_KEY) !== 'off';
  const saved = localStorage.getItem(DIFFICULTY_KEY);
  if (saved in DIFFICULTY) difficulty = saved;
} catch { /* private mode */ }
for (const el of difficultyEls) el.checked = el.value === difficulty;
gravityEl.addEventListener('change', () => {
  if (untouched()) setGravity(game, gravityEl.checked);
  try { localStorage.setItem(GRAVITY_KEY, gravityEl.checked ? 'on' : 'off'); } catch { /* private mode */ }
});
for (const el of difficultyEls) {
  el.addEventListener('change', () => {
    difficulty = el.value;
    try { localStorage.setItem(DIFFICULTY_KEY, difficulty); } catch { /* private mode */ }
    // Nothing has been fired yet, so the opening row is simply dealt again.
    // After a lost game the choice waits for the next one.
    if (untouched()) newGame();
  });
}
function lockSettings() {
  const locked = !(untouched() || game.phase === 'over');
  gravityEl.disabled = locked;
  for (const el of difficultyEls) el.disabled = locked;
  $('game-settings').classList.toggle('locked', locked);
  $('lock-note').hidden = !locked;
}

function space() {
  const top = document.querySelector('.bar').offsetHeight || 54;
  const side = 10, bottom = 40;
  return { x: side, y: top, w: Math.max(60, view.w - side * 2), h: Math.max(60, view.h - top - bottom) };
}

function untouched() {
  return !game || (game.level === 1 && game.phase === 'aim');
}

function newGame() {
  const s = space();
  const { cols, rows } = gridFor(s.w, s.h);
  game = createGame(cols, rows, Math.random, gravityEl.checked, difficulty);
  drag = null;
  shownLevel = -1;
  overClock = 0;
  overShown = false;
  sweep = -1;
  rowParty = null;
  bannerEl.classList.remove('show');
  $('over').hidden = true;
  layout();
}

function layout() {
  view.w = window.innerWidth;
  view.h = window.innerHeight;
  view.dpr = Math.min(window.devicePixelRatio || 1, 3);
  canvas.width = Math.round(view.w * view.dpr);
  canvas.height = Math.round(view.h * view.dpr);

  const s = space();
  // A game that has not been played yet takes the shape of the new window. One
  // that has keeps its grid, and the grid is fitted inside whatever it is given.
  if (untouched()) {
    const { cols, rows } = gridFor(s.w, s.h);
    if (!game || cols !== game.cols || rows !== game.rows) game = createGame(cols, rows, Math.random, gravityEl.checked, difficulty);
  }
  // Whole pixels, so borders land on the pixel grid and stay sharp.
  field.cell = Math.max(4, Math.floor(Math.min(s.w / game.cols, s.h / game.rows)));
  field.w = field.cell * game.cols;
  field.h = field.cell * game.rows;
  field.x = s.x + Math.round((s.w - field.w) / 2);
  field.y = s.y + Math.round((s.h - field.h) / 2);

  frameEl.style.cssText = `left:${field.x - 1}px;top:${field.y - 1}px;width:${field.w + 2}px;height:${field.h + 2}px`;
  hudEl.style.cssText = `left:${field.x}px;top:${field.y + field.h + 9}px;width:${field.w}px`;
  bannerEl.style.left = `${field.x}px`;
  bannerEl.style.width = `${field.w}px`;
  placeBanner();
  document.body.classList.add('placed');
  buildAtlas();
}

function buildAtlas() {
  if (!gl) return;
  const px = Math.max(6, Math.round(field.cell * BRICK * 0.4 * view.dpr));
  if (px === atlas.px) return;
  atlas.px = px;
  const c = document.createElement('canvas');
  const ctx = c.getContext('2d');
  const font = `600 ${px}px ${MONO}`;
  ctx.font = font;
  const m = ctx.measureText('0123456789');
  atlas.gw = Math.ceil(ctx.measureText('0').width);
  const up = Math.ceil(m.actualBoundingBoxAscent), down = Math.ceil(m.actualBoundingBoxDescent);
  atlas.gh = up + down + 2;
  c.width = atlas.gw * 10;
  c.height = atlas.gh;
  ctx.font = font;
  ctx.fillStyle = '#fff';
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'center';
  for (let d = 0; d < 10; d++) ctx.fillText(String(d), atlas.gw * (d + 0.5), up + 1);
  gl.bindTexture(gl.TEXTURE_2D, atlasTex);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, c);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
}

// --- drawing ---------------------------------------------------------------

const X = (gx) => field.x + gx * field.cell;
const Y = (gy) => field.y + gy * field.cell;
const WHITE = [1, 1, 1];

// A brick's colors. The hue is set by how far down the field it is and by how
// much of its full count it still carries: a fresh brick at the top is
// blue-violet, a worn one beside it is nearer green, and every brick runs
// through to red as it nears the player's row, whatever its number. The fill
// is a dark shade of that hue; the border and the number are a light tint of
// the same one.
function hsl(hue, sat, light) {
  const a = sat * Math.min(light, 1 - light);
  const f = (n) => {
    const k = (n + hue / 30) % 12;
    return light - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
  };
  return [f(0), f(8), f(4)];
}
function colors(row, brick) {
  const depth = Math.min(1, Math.max(0, (row - 1) / Math.max(1, game.rows - 3)));
  const full = game.level * worth(brick.kind);
  const share = Math.min(1, Math.max(1, brick.hits) / full);
  const hue = (1 - depth) * (170 + 80 * share);
  return { fill: hsl(hue, 0.7, 0.3), edge: hsl(hue, 0.9, 0.8) };
}

// A fresh brick in the top row, which is what every brick of a newest row is
// when it arrives: the row banner takes its colors from this.
const NEW_ROW = { fill: hsl(250, 0.7, 0.3), edge: hsl(250, 0.9, 0.8), text: hsl(250, 1, 0.92) };

// A capsule from (ax, ay) to (bx, by), all in CSS pixels.
function capsule(ax, ay, bx, by, r, alpha, tailScale = 1, tailAlpha = alpha, stroke = 0) {
  const pad = r + 1.5;
  quad(shapeP,
    Math.min(ax, bx) - pad, Math.min(ay, by) - pad, Math.max(ax, bx) + pad, Math.max(ay, by) + pad,
    () => [], [ax, ay, bx, by, r, tailScale, tailAlpha, stroke, ...WHITE, alpha]);
}

function draw() {
  gl.viewport(0, 0, canvas.width, canvas.height);
  gl.clearColor(BG[0], BG[1], BG[2], 1);
  gl.clear(gl.COLOR_BUFFER_BIT);

  const cell = field.cell;
  const side = BRICK * cell;
  // Bricks ease down a row while the round turns over.
  const s = game.slide;
  const lift = game.phase === 'advance' && !game.holding ? s * s * (3 - 2 * s) : 0;
  // Once the game is lost the bricks breathe slowly in and out.
  const fade = game.phase === 'over' ? 0.6 + 0.4 * Math.cos((overClock * Math.PI * 2) / 3.6) : 1;

  // A cleared field: every cell lights in turn, corner to corner, through the
  // whole rainbow. They go into the batch ahead of the bricks, so the new row
  // arrives on top of them.
  if (sweep >= 0) {
    const span = game.cols + game.rows - 2;
    for (let r = 0; r < game.rows; r++) {
      for (let c = 0; c < game.cols; c++) {
        const phase = (c + r) / span;
        const k = ((sweep / SWEEP_TIME) * 1.5 - phase) / 0.5;
        if (k <= 0 || k >= 1) continue;
        const hue = phase * 300;
        const x0 = Math.round(X(c + GAP / 2)), y0 = Math.round(Y(r + GAP / 2));
        quad(bricksP, x0, y0, x0 + side, y0 + side,
          (u, v) => [u * 2 - 1, v * 2 - 1],
          [0, 0, 0, 0, 0, Math.sin(Math.PI * k) * 0.8, 0, ...hsl(hue, 0.8, 0.45), ...hsl(hue, 0.9, 0.8)]);
      }
    }
  }

  // A cleared newest row: one solid bar where the row was, edge to edge, in
  // the color the row's own bricks were. It arrives and leaves the way a
  // brick dissolves, as ONE wave running the length of the bar, left to
  // right. The bar is a piece per column butted together; each piece is told
  // the wave started at the far end of the whole bar, not at its own edge, so
  // the pieces do not each run a wave of their own. The words sit on top, in
  // the DOM.
  if (rowParty) {
    const t = rowParty.t, n = game.cols;
    const y0 = Math.round(Y(1 + GAP / 2));
    const { fill, edge } = NEW_ROW;
    // The shader delays each small square by 0.28 per unit from the origin
    // (a piece is 2 units wide) plus up to 0.2, then takes 0.5 to shrink it.
    const full = 0.28 * n + 0.6;
    const arrive = Math.min(1, t / ROW_IN);
    const leave = Math.min(1, Math.max(0, (t - (CHEER.row - ROW_OUT)) / ROW_OUT));
    // Arriving is the dissolve run backward from the right-hand end.
    const gone = (leave > 0 ? leave : 1 - arrive) * full;
    for (let c = 0; c < n && gone < full; c++) {
      const origin = leave > 0 ? -1 - 2 * c : 1 + 2 * (n - 1 - c);
      quad(bricksP, X(c), y0, X(c + 1), y0 + side,
        (u, v) => [u * 2 - 1, v * 2 - 1],
        [0, gone, origin, 0, c * 0.37, 1, 3, ...fill, ...edge]);
    }
  }

  const gw = atlas.gw / view.dpr, gh = atlas.gh / view.dpr;
  for (const b of game.bricks) {
    const x0 = Math.round(X(b.col + GAP / 2));
    const row = b.row - (b.dying ? 0 : lift);
    const y0 = Math.round(Y(row + GAP / 2));
    const { fill, edge } = colors(row, b);
    quad(bricksP, x0, y0, x0 + side, y0 + side,
      (u, v) => [u * 2 - 1, v * 2 - 1],
      [b.flash, b.dissolve, b.hx, b.hy, b.seed, b.born, b.kind === 'bomb' ? 1 : b.kind === 'halt' ? 2 : 0, ...fill, ...edge]);
    if (b.hits <= 0) continue;
    const text = String(b.hits);
    // Up to three digits at full size; anything longer is squeezed to fit.
    const k = Math.min(1, (side * 0.8) / (text.length * gw));
    const w = gw * k, h = gh * k;
    let tx = x0 + side / 2 - (w * text.length) / 2;
    const ty = y0 + side / 2 - h / 2;
    if (k === 1) tx = Math.round(tx);
    for (const ch of text) {
      const d = ch.charCodeAt(0) - 48;
      quad(textP, tx, k === 1 ? Math.round(ty) : ty, tx + w, (k === 1 ? Math.round(ty) : ty) + h,
        (u, v) => [(d + u) / 10, v], [...edge, b.born * fade]);
      tx += w;
    }
  }
  gl.useProgram(bricksP.p);
  gl.uniform1f(bricksP.uniforms.u_bw, (2 * Math.max(1, side * 0.03)) / side);
  gl.uniform1f(bricksP.uniforms.u_aa, 2 / (side * view.dpr));
  gl.uniform1f(bricksP.uniforms.u_fade, fade);
  flush(bricksP);
  gl.useProgram(textP.p);
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, atlasTex);
  gl.uniform1i(textP.uniforms.u_tex, 0);
  flush(textP);

  const r = BALL_R * cell;
  const m = muzzle(game);

  // The aim: a line out to the handle, the handle, and the path the first ball
  // will take until it meets something.
  if (drag) {
    if (drag.shot) {
      const hx = X(m.x + drag.shot.hx), hy = Y(m.y + drag.shot.hy);
      capsule(X(m.x), Y(m.y), hx, hy, 0.75, 0.3);
      capsule(hx, hy, hx, hy, r * 2.2, 0.9, 1, 0.9, 1.5);
      const pts = trace(game, drag.shot);
      for (let i = 0; i < pts.length; i += 2) {
        const fade = 0.75 * (1 - i / 2 / 26);
        capsule(X(pts[i]), Y(pts[i + 1]), X(pts[i]), Y(pts[i + 1]), r * 0.6, fade);
      }
    } else {
      // Too close to the triangle to be a shot. Letting go here does nothing.
      capsule(drag.px, drag.py, drag.px, drag.py, r * 2.2, 0.35, 1, 0.35, 1.5);
    }
  }

  gl.useProgram(shapeP.p);
  gl.uniform1f(shapeP.uniforms.u_dpr, view.dpr);
  flush(shapeP);

  // Balls are cut off at the edge of the field, which is all a sinking ball
  // needs: it keeps going down and the floor line takes it.
  for (const ball of game.balls) {
    if (ball.state === 'home') continue;
    const bx = X(ball.x), by = Y(ball.y);
    if (ball.state === 'flying') {
      const t = 0.028;
      capsule(bx - ball.vx * t * cell, by - ball.vy * t * cell, bx, by, r, 0.4, 0.15, 0);
    }
    capsule(bx, by, bx, by, r, 1);
  }
  gl.enable(gl.SCISSOR_TEST);
  gl.scissor(Math.round(field.x * view.dpr), canvas.height - Math.round((field.y + field.h) * view.dpr),
    Math.round(field.w * view.dpr), Math.round(field.h * view.dpr));
  flush(shapeP);
  gl.disable(gl.SCISSOR_TEST);

  // The player: a white triangle standing on the floor. When the game is lost
  // it turns red, then bursts into sixteen shards that fly apart and fade.
  const tx = X(game.launcherX), base = Y(game.rows), th = TRI_H * cell;
  const tri = [[tx, base - th], [tx - th * 0.58, base], [tx + th * 0.58, base]];
  const red = game.phase === 'over' ? Math.min(1, overClock / REDDEN) : 0;
  const burst = game.phase === 'over' ? Math.min(1, Math.max(0, (overClock - REDDEN) / BURST)) : 0;
  if (burst === 0) {
    for (const [x, y] of tri) vert(flatP, x, y);
  } else if (burst < 1) {
    const cx = tx, cy = base - th / 3;
    const out = 1 - (1 - burst) * (1 - burst);
    shards(tri, 2).forEach((shard, i) => {
      const sx = (shard[0][0] + shard[1][0] + shard[2][0]) / 3, sy = (shard[0][1] + shard[1][1] + shard[2][1]) / 3;
      // Away from the middle, and up: the floor is right underneath.
      const dx = (sx - cx) / th, dy = (sy - cy) / th - 0.45;
      const far = th * (2.2 + 1.6 * ((i * 0.618) % 1)) * out;
      const turn = (i % 2 ? 1 : -1) * (1.5 + i * 0.2) * out, shrink = 1 - 0.6 * burst;
      const cos = Math.cos(turn) * shrink, sin = Math.sin(turn) * shrink;
      for (const [x, y] of shard) {
        const px = x - sx, py = y - sy;
        vert(flatP, sx + dx * far + px * cos - py * sin, sy + dy * far + px * sin + py * cos);
      }
    });
  }
  const alpha = 1 - burst * burst;
  gl.useProgram(flatP.p);
  gl.uniform4f(flatP.uniforms.u_color, alpha, (1 - 0.77 * red) * alpha, (1 - 0.81 * red) * alpha, alpha);
  flush(flatP);
}

// The celebrations. The rules hold the round still for CHEER seconds while
// one runs, so both are over before the next row comes in.
//
// A cleared field gets a strip across the middle and the rainbow sweep. A
// cleared newest row is announced where that row was: the top row.
const SWEEP_TIME = CHEER.all;
const ROW_IN = 0.5, ROW_OUT = 0.55; // the wave's run along the bar, each way
let sweep = -1;      // seconds into the sweep, or -1
let rowParty = null; // { t }
function celebrate(feat) {
  bannerEl.classList.remove('show', 'on-row');
  if (feat === 'all') {
    bannerEl.textContent = 'Field Cleared!';
    bannerEl.style.color = '';
    rowParty = null;
    sweep = 0;
  } else {
    bannerEl.textContent = 'Newest Row Cleared!';
    bannerEl.classList.add('on-row');
    rowParty = { t: 0 };
    bannerEl.style.color = `rgb(${NEW_ROW.text.map((v) => Math.round(v * 255)).join(' ')})`;
  }
  placeBanner();
  void bannerEl.offsetWidth; // so the animation starts over
  bannerEl.classList.add('show');
}
function placeBanner() {
  const side = BRICK * field.cell;
  bannerEl.style.left = `${field.x}px`;
  bannerEl.style.width = `${field.w}px`;
  if (bannerEl.classList.contains('on-row') && rowParty) {
    // One brick tall, on the row, the words as large as the field has room for.
    bannerEl.style.top = `${Math.round(field.y + (1 + GAP / 2) * field.cell)}px`;
    bannerEl.style.height = bannerEl.style.lineHeight = `${side}px`;
    bannerEl.style.fontSize = `${Math.min(17, (field.w * 0.92) / 12.5)}px`;
  } else {
    bannerEl.style.top = `${field.y + Math.round(field.h * 0.4)}px`;
    bannerEl.style.height = bannerEl.style.lineHeight = bannerEl.style.fontSize = '';
  }
}

// The losing sequence, in seconds from the moment the game is lost: the
// triangle reddens, bursts, and the card starts to arrive as the shards go.
const REDDEN = 0.35, BURST = 0.6, CARD_AT = 0.8, CARD_FADE = 1;
let overClock = 0;
let overShown = false;

// Cut a triangle into four through the middles of its sides, `depth` times.
function shards(t, depth) {
  if (!depth) return [t];
  const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  const [a, b, c] = t, ab = mid(a, b), bc = mid(b, c), ca = mid(c, a);
  return [[a, ab, ca], [ab, b, bc], [ca, bc, c], [ab, bc, ca]].flatMap((x) => shards(x, depth - 1));
}

// --- input -----------------------------------------------------------------

let drag = null; // { id, px, py, shot }
let paused = false;

function aimAt(e) {
  if (!drag) return;
  const m = muzzle(game);
  drag.px = e.clientX;
  drag.py = e.clientY;
  drag.shot = aimFrom(game, (e.clientX - field.x) / field.cell - m.x, (e.clientY - field.y) / field.cell - m.y);
}

canvas.addEventListener('pointerdown', (e) => {
  if (paused || drag || game.phase !== 'aim' || (e.pointerType === 'mouse' && e.button !== 0)) return;
  drag = { id: e.pointerId, px: 0, py: 0, shot: null };
  canvas.setPointerCapture(e.pointerId);
  aimAt(e);
  e.preventDefault();
});
canvas.addEventListener('pointermove', (e) => {
  if (drag && e.pointerId === drag.id) aimAt(e);
});
canvas.addEventListener('pointerup', (e) => {
  if (!drag || e.pointerId !== drag.id) return;
  aimAt(e);
  if (fire(game, drag.shot)) hintEl.classList.add('gone');
  drag = null;
});
canvas.addEventListener('pointercancel', (e) => {
  if (drag && e.pointerId === drag.id) drag = null;
});
// The browser's own gestures have no business on the field.
for (const type of ['contextmenu', 'gesturestart', 'dblclick']) {
  document.addEventListener(type, (e) => e.preventDefault());
}
document.addEventListener('touchmove', (e) => {
  if (!e.target.closest('.sheet')) e.preventDefault();
}, { passive: false });

// --- sheets ----------------------------------------------------------------

const menuBtn = $('menu-btn');
const scrim = $('scrim');
function openMenu() {
  drag = null;
  paused = true;
  lockSettings();
  scrim.hidden = false;
  document.body.classList.add('menu-open');
  menuBtn.setAttribute('aria-expanded', 'true');
}
function closeMenu() {
  paused = false;
  scrim.hidden = true;
  document.body.classList.remove('menu-open');
  menuBtn.setAttribute('aria-expanded', 'false');
}
menuBtn.addEventListener('click', openMenu);
$('over-menu-btn').addEventListener('click', openMenu);
$('close-btn').addEventListener('click', closeMenu);
$('done-btn').addEventListener('click', closeMenu);
$('restart-btn').addEventListener('click', () => { newGame(); closeMenu(); });
$('again-btn').addEventListener('click', newGame);
scrim.addEventListener('click', (e) => { if (e.target === scrim) closeMenu(); });
window.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if (drag) drag = null; else if (!scrim.hidden) closeMenu();
});

// The best level is kept for each difficulty. Scores from before there was a
// choice were all made on hard.
function best(key) {
  try {
    return Number(localStorage.getItem(key) ?? (game.difficulty === 'hard' ? localStorage.getItem(BEST_KEY) : 0)) || 0;
  } catch { return 0; }
}

// The card arrives over a second and takes no clicks until it has: a tap
// meant as the next shot must not start a new game.
let overTimer = 0;
function gameOver() {
  const key = `${BEST_KEY}:${game.difficulty}`;
  const top = Math.max(best(key), game.level);
  try { localStorage.setItem(key, String(top)); } catch { /* private mode */ }
  $('over-level').textContent = game.level;
  $('over-best').textContent = top;
  const over = $('over');
  over.inert = true;
  over.classList.add('arriving');
  over.hidden = false;
  clearTimeout(overTimer);
  overTimer = setTimeout(() => { over.inert = false; over.classList.remove('arriving'); }, CARD_FADE * 1000);
}

// --- loop ------------------------------------------------------------------

let last = 0;
let shownLevel = -1;

function tick(now) {
  requestAnimationFrame(tick);
  // The game runs on the clock, not on the frame count: a screen drawing 30
  // frames a second (a phone saving power) or fewer plays at the same speed as
  // one drawing 120. A long frame is played as several short steps. Only a
  // real gap, a tab that was away, is cut short.
  const dt = Math.min((now - last) / 1000, 0.1);
  last = now;
  if (!paused) {
    for (let left = dt; left > 1e-6; left -= 1 / 60) step(game, Math.min(left, 1 / 60));
  }
  // Sounds will be made from these. For now only the hold and the feats show.
  for (const e of game.events) {
    if (e.type === 'feat') celebrate(e.feat);
    else if (e.type === 'hold') {
      hintEl.textContent = 'Field held';
      hintEl.classList.remove('gone');
    }
  }
  game.events.length = 0;
  if (sweep >= 0 && !paused) {
    sweep += dt;
    if (sweep > SWEEP_TIME) sweep = -1;
  }
  if (rowParty && !paused) {
    rowParty.t += dt;
    if (rowParty.t > CHEER.row) rowParty = null;
  }

  if (game.level !== shownLevel) {
    shownLevel = game.level;
    levelEl.textContent = shownLevel;
  }
  // The losing sequence runs on its own clock, menu open or not.
  if (game.phase === 'over') {
    overClock += dt;
    if (!overShown && overClock >= CARD_AT) { overShown = true; gameOver(); }
  }
  if (gl) draw();
}

window.addEventListener('resize', layout);
window.addEventListener('orientationchange', layout);
newGame();
requestAnimationFrame((t) => { last = t; tick(t); });

// A handle for the headless harness and the console. Not used by the page.
window.bentBB = {
  get game() { return game; },
  get field() { return field; },
  set paused(v) { paused = !!v; },
  celebrate,
  shoot(angleDeg, power = 1) {
    const a = (angleDeg * Math.PI) / 180, reach = power * game.maxDrag;
    return fire(game, aimFrom(game, Math.cos(a) * reach, -Math.sin(a) * reach));
  },
  skip(seconds) { for (let i = 0; i < seconds * 60; i++) step(game, 1 / 60); game.events.length = 0; },
};
