// smart-worker.js — нейросети AI Фото в отдельном потоке: «убрать объект» и «убрать фон».
// Всё считается на компьютере человека: снимок никуда не отправляется.
let ort = null;
let base = '';
let list = null;
const sessions = {};

async function load(name, tell) {
  if (!list) list = await (await fetch(base + 'list.json', { cache: 'no-cache' })).json();
  const { size, parts } = list[name];
  const out = new Uint8Array(size);
  let at = 0;
  for (let i = 0; i < parts; i++) {
    const url = base + name + '.' + String(i).padStart(2, '0') + '.bin';
    let buf = null;
    for (let t = 0; t < 3 && !buf; t++) {
      try { const r = await fetch(url); if (r.ok) buf = new Uint8Array(await r.arrayBuffer()); else if (r.status === 404) break; } catch { /* ещё раз */ }
    }
    if (!buf || at + buf.length > size) throw new Error('не загрузился файл ' + url.split('/').slice(-3).join('/'));
    out.set(buf, at);
    at += buf.length;
    if (tell) tell(at, size);
  }
  if (at !== size) throw new Error('файл ' + name + ' загрузился не целиком');
  return out;
}
async function session(name) {
  if (sessions[name]) return sessions[name];
  const say = (text) => (at, size) => postMessage({ progress: `${text} ${Math.round((at / size) * 100)}%` });
  if (!ort) {
    const wasm = await load('ort', say('Загружаю инструмент:'));
    ort = await import(base + 'ort.js');
    ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 1) : 1;
    ort.env.wasm.proxy = false;
    ort.env.wasm.wasmBinary = wasm.buffer;
    ort.env.logLevel = 'error';
  }
  const model = await load(name, say('Загружаю (один раз):'));
  sessions[name] = await ort.InferenceSession.create(model, { executionProviders: ['wasm'], graphOptimizationLevel: 'all' });
  return sessions[name];
}

const canvas = (w, h) => { const c = new OffscreenCanvas(w, h); const g = c.getContext('2d', { willReadFrequently: true }); g.imageSmoothingQuality = 'high'; return [c, g]; };

// Уменьшение ступенями вдвое: иначе мелкие детали рябят.
function resized(src, sx, sy, sw, sh, w, h) {
  let [c, g] = canvas(sw, sh);
  g.drawImage(src, sx, sy, sw, sh, 0, 0, sw, sh);
  while (c.width > w * 2 || c.height > h * 2) {
    const [n, k] = canvas(Math.max(w, Math.ceil(c.width / 2)), Math.max(h, Math.ceil(c.height / 2)));
    k.drawImage(c, 0, 0, n.width, n.height);
    c = n;
  }
  const [out, k] = canvas(w, h);
  k.drawImage(c, 0, 0, w, h);
  return out;
}

// Прямоугольники, которые почти касаются, считаются одной областью: иначе одна дорисовка мешает другой.
function groups(boxes) {
  const list = boxes.map((b) => b.slice());
  for (let again = true; again;) {
    again = false;
    for (let i = 0; i < list.length && !again; i++) for (let j = i + 1; j < list.length; j++) {
      const a = list[i], b = list[j];
      const gap = 0.12 * Math.max(a[2] - a[0], a[3] - a[1], b[2] - b[0], b[3] - b[1]);
      if (a[0] - gap < b[2] && b[0] - gap < a[2] && a[1] - gap < b[3] && b[1] - gap < a[3]) {
        list[i] = [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])];
        list.splice(j, 1);
        again = true;
        break;
      }
    }
  }
  return list;
}

/** Убрать объекты: mask — холст размера снимка, непрозрачное — убрать. Возвращает заплатку с мягким краем. */
async function erase({ w, h, rgba, boxes, mask }) {
  const s = await session('erase');
  const [img, ig] = canvas(w, h);
  ig.putImageData(new ImageData(new Uint8ClampedArray(rgba), w, h), 0, 0);
  const [mk, mg] = canvas(w, h);
  let areas;
  if (mask) {                                   // выделение человека: альфа заплатки mask.w × mask.h в точке mask.x, mask.y
    const id = new ImageData(mask.w, mask.h);
    for (let i = 0; i < mask.a.length; i++) id.data[i * 4 + 3] = mask.a[i];
    mg.putImageData(id, mask.x, mask.y);
    areas = [[mask.x, mask.y, mask.x + mask.w, mask.y + mask.h]];
  } else {
    mg.fillStyle = '#000';
    const grown = boxes.map(([x0, y0, x1, y1]) => {
      const m = Math.max(3, 0.03 * Math.max(x1 - x0, y1 - y0));
      return [Math.max(0, x0 - m), Math.max(0, y0 - m), Math.min(w, x1 + m), Math.min(h, y1 + m)].map(Math.round);
    }).filter((b) => b[2] - b[0] > 1 && b[3] - b[1] > 1);
    if (!grown.length) throw new Error('область пустая');
    for (const [x0, y0, x1, y1] of grown) { mg.beginPath(); mg.roundRect(x0, y0, x1 - x0, y1 - y0, Math.min(x1 - x0, y1 - y0) * 0.12); mg.fill(); }
    areas = groups(grown);
  }
  let n = 0;
  for (const [x0, y0, x1, y1] of areas) {
    postMessage({ progress: areas.length > 1 ? `Дорисовываю фон: ${++n} из ${areas.length}` : 'Дорисовываю фон…' });
    // Квадрат вокруг области с запасом, чтобы сеть видела, чем продолжать.
    const side = Math.round(Math.max(512, Math.max(x1 - x0, y1 - y0) * 1.7));
    const sw = Math.min(side, w), sh = Math.min(side, h);
    const X = Math.round(Math.min(Math.max(0, (x0 + x1) / 2 - sw / 2), w - sw)), Y = Math.round(Math.min(Math.max(0, (y0 + y1) / 2 - sh / 2), h - sh));
    const k = 512 / Math.max(sw, sh);
    const cw = Math.max(1, Math.round(sw * k)), ch = Math.max(1, Math.round(sh * k));
    const [c1, g1] = canvas(512, 512);
    g1.fillStyle = '#000'; g1.fillRect(0, 0, 512, 512);
    g1.drawImage(resized(img, X, Y, sw, sh, cw, ch), 0, 0);
    const [c2, g2] = canvas(512, 512);
    g2.drawImage(resized(mk, X, Y, sw, sh, cw, ch), 0, 0);
    void c1; void c2;
    const p = g1.getImageData(0, 0, 512, 512).data, q = g2.getImageData(0, 0, 512, 512).data, N = 512 * 512;
    const x = new Float32Array(4 * N);
    for (let i = 0; i < N; i++) {
      const hole = q[i * 4 + 3] > 40 ? 1 : 0;
      x[i] = 0.5 - hole;
      if (!hole) for (let c = 0; c < 3; c++) x[(c + 1) * N + i] = p[i * 4 + c] / 127.5 - 1;
    }
    const y = (await s.run({ x: new ort.Tensor('float32', x, [1, 4, 512, 512]) })).y.data;
    const o = new ImageData(512, 512);
    for (let i = 0; i < N; i++) { for (let c = 0; c < 3; c++) o.data[i * 4 + c] = y[c * N + i] * 127.5 + 127.5; o.data[i * 4 + 3] = 255; }
    const [r, rg] = canvas(512, 512);
    rg.putImageData(o, 0, 0);
    ig.drawImage(r, 0, 0, cw, ch, X, Y, sw, sh);   // следующая область увидит уже дорисованное; наружу уйдёт только заплатка по маске
    if (areas.length > 1) {                        // вне маски возвращаем исходные точки
      const [keep, kg] = canvas(sw, sh);
      kg.drawImage(img, X, Y, sw, sh, 0, 0, sw, sh);
      kg.globalCompositeOperation = 'destination-in'; kg.drawImage(mk, X, Y, sw, sh, 0, 0, sw, sh);
      ig.putImageData(new ImageData(new Uint8ClampedArray(rgba), w, h), 0, 0, X, Y, sw, sh);
      ig.drawImage(keep, X, Y);
    }
  }
  // Заплатка: всё, что под маской, с мягким краем.
  const all = areas.reduce((a, b) => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])]);
  const soft = Math.max(1.5, Math.min(6, Math.max(w, h) / 700));
  const pad = Math.ceil(soft * 3);
  let [x0, y0, x1, y1] = [Math.max(0, all[0] - pad), Math.max(0, all[1] - pad), Math.min(w, all[2] + pad), Math.min(h, all[3] + pad)];
  if ((x1 - x0) % 2) { if (x1 < w) x1++; else if (x0 > 0) x0--; else x1--; }
  if ((y1 - y0) % 2) { if (y1 < h) y1++; else if (y0 > 0) y0--; else y1--; }
  const [out, g] = canvas(x1 - x0, y1 - y0);
  g.filter = `blur(${soft}px)`;
  g.drawImage(mk, -x0, -y0);
  g.filter = 'none';
  g.globalCompositeOperation = 'source-in';
  g.drawImage(img, -x0, -y0);
  const d = g.getImageData(0, 0, out.width, out.height).data;
  return { x: x0, y: y0, w: out.width, h: out.height, rgba: d };
}

/** Главный объект снимка: маска 0…255 размера снимка. */
async function cutout({ w, h, rgba }) {
  const s = await session('cutout');
  postMessage({ progress: 'Отделяю объект от фона…' });
  const [img, ig] = canvas(w, h);
  ig.putImageData(new ImageData(new Uint8ClampedArray(rgba), w, h), 0, 0);
  const S = 320, N = S * S;
  const p = resized(img, 0, 0, w, h, S, S).getContext('2d').getImageData(0, 0, S, S).data;
  let top = 1;
  for (let i = 0; i < N * 4; i++) if (i % 4 !== 3 && p[i] > top) top = p[i];
  const mean = [0.485, 0.456, 0.406], std = [0.229, 0.224, 0.225];
  const x = new Float32Array(3 * N);
  for (let i = 0; i < N; i++) for (let c = 0; c < 3; c++) x[c * N + i] = (p[i * 4 + c] / top - mean[c]) / std[c];
  const y = (await s.run({ [s.inputNames[0]]: new ort.Tensor('float32', x, [1, 3, S, S]) }))[s.outputNames[0]].data;
  let lo = 1, hi = 0;
  for (let i = 0; i < N; i++) { if (y[i] < lo) lo = y[i]; if (y[i] > hi) hi = y[i]; }
  if (hi < 0.35) return { found: false };
  const v = new Float32Array(N);
  for (let i = 0; i < N; i++) v[i] = (y[i] - lo) / (hi - lo);
  // Мелкие клочки в стороне от объекта — не объект.
  const id = new Int32Array(N), size = [0];
  for (let i = 0; i < N; i++) {
    if (id[i] || v[i] < 0.3) continue;
    const st = [i], me = size.length; id[i] = me; size.push(0);
    while (st.length) {
      const j = st.pop(); size[me]++;
      const cx = j % S;
      for (const q of [cx ? j - 1 : -1, cx < S - 1 ? j + 1 : -1, j - S, j + S]) if (q >= 0 && q < N && !id[q] && v[q] >= 0.3) { id[q] = me; st.push(q); }
    }
  }
  const big = Math.max(...size);
  const o = new ImageData(S, S);
  for (let i = 0; i < N; i++) {
    let a = v[i] < 0.06 ? 0 : v[i] > 0.94 ? 1 : v[i];
    if (id[i] ? size[id[i]] < big * 0.08 : a < 0.3 && ![i - 1, i + 1, i - S, i + S, i - 2, i + 2].some((q) => id[q] && size[id[q]] >= big * 0.08)) a = 0;
    o.data[i * 4 + 3] = a * 255;
  }
  const [m, mg] = canvas(S, S);
  mg.putImageData(o, 0, 0);
  const [f, fg] = canvas(w, h);
  fg.drawImage(m, 0, 0, w, h);
  const d = fg.getImageData(0, 0, w, h).data;
  const mask = new Uint8Array(w * h);
  let sum = 0;
  for (let i = 0; i < mask.length; i++) { mask[i] = d[i * 4 + 3]; sum += mask[i]; }
  void f;
  const share = sum / 255 / mask.length;
  return { found: share > 0.002 && share < 0.985, mask, share };
}

onmessage = async (e) => {
  const { id, op, args } = e.data;
  if (op === 'init') { base = args.base; return; }
  try {
    const r = await (op === 'erase' ? erase(args) : cutout(args));
    const give = [r.rgba && r.rgba.buffer, r.mask && r.mask.buffer].filter(Boolean);
    postMessage({ id, result: r }, give);
  } catch (err) { postMessage({ id, error: String((err && err.message) || err) }); }
};
