/* AI Фото — помощник внутри редактора.
 *
 * Панель в браузере разговаривает с моделью через api/assistant.php, а действия
 * выполняет в самом редакторе через мост window.__photocraftNative
 * (apps/photocraft-web/src/control_bridge.rs): те же команды, что у десктопного
 * канала управления (docs/control-protocol.md).
 *
 * Без сборщиков и зависимостей: один файл, подключается из index.html.
 */
(() => {
  'use strict';

  const CFG = Object.assign({
    api: 'api/assistant.php',
    labels: 'studio/ru-labels.json',
    language: 'ru',            // язык интерфейса редактора; '' — не трогать
    defaultTheme: 'brand',     // тема при первом запуске
    maxSteps: 50,              // шагов подряд в «Сделай» по умолчанию (в панели: шестерёнка → 10…без ограничений)
    screenshotMax: 1024,       // длинная сторона снимка экрана для модели, px
    openOnStart: false,
    files: 'api/files.php',    // «Мои файлы» на сервере; '' — выключить
  }, window.STUDIO_CONFIG || {});
  // Страница сборки лежит в b/<номер>/ (studio/build/versioned.sh); адреса из настроек — от папки приложения.
  const fromRoot = (p) => { try { return new URL(p, window.STUDIO_ROOT || document.baseURI).href; } catch { return p; } };
  CFG.api = fromRoot(CFG.api);
  CFG.files = CFG.files ? fromRoot(CFG.files) : CFG.files;
  // Домик ведёт в панель управления ('../' — прежнее значение из старых настроек).
  CFG.homeUrl = fromRoot(!CFG.homeUrl || CFG.homeUrl === '../' ? '/dashboard' : CFG.homeUrl);
  // Редактор сам читает адрес домика из настроек.
  window.STUDIO_CONFIG = Object.assign(window.STUDIO_CONFIG || {}, { homeUrl: CFG.homeUrl });

  // Редактор открывает ссылки через window.open. «Все приложения» на его стартовом экране ведёт на адрес-метку
  // (studio/build/prepare.py) — по нему уходим на главную; наружу, в интернет, программа не ходит.
  const HOME_MARK = 'https://studio.invalid/home';
  const nativeOpen = window.open.bind(window);
  window.open = function (url, ...rest) {
    const u = String(url || '');
    if (/studio\.invalid\/bug|storytold\/[\w-]+\/issues/i.test(u)) { fbOpen('bug'); return null; }
    if (u.startsWith(HOME_MARK)) { location.href = CFG.homeUrl; return null; }
    if (/^(https?:)?\/\//i.test(u) && !u.startsWith(location.origin)) {
      try { toast('Ссылки на внешние сайты в этой установке отключены.'); } catch { /* панель ещё не готова */ }
      return null;
    }
    return nativeOpen(url, ...rest);
  };
  const DARK_THEMES = new Set(['brand', 'pro', 'proMedium', 'studio', 'solarizedDark', 'adwaitaDark', 'breezeDark', 'softDark']);
  const READ_TOOLS = new Set(['find_commands', 'get_state', 'look_at_screen', 'look_at_image']);
  // Никогда: выход, внешние ссылки, служебное, смена темы (у панели своя кнопка).
  const DENY = /^(app\.|help\.|ui\.gpu|window\.theme\.|file\.(quit|exit|print))/;
  // Только после подтверждения пользователя.
  const CONFIRM = /(^file\.(close|revert|save)|delete|remove(?!Background)|clear|purge|flatten|merge|discard|reset)/i;

  // ------------------------------------------------------------------ мост к редактору
  const PC = {
    ready: () => !!(window.__photocraftNative && typeof window.__photocraftNative.call === 'function'),
    async raw(method, params) {
      if (!PC.ready()) throw new Error('Редактор ещё загружается');
      const text = await window.__photocraftNative.call(method, JSON.stringify(params ?? {}));
      return JSON.parse(text);
    },
    async call(method, params) {
      const r = await PC.raw(method, params);
      if (r && r.ok === false) throw new Error(r.error || 'команда не выполнена');
      return r && Object.prototype.hasOwnProperty.call(r, 'result') ? r.result : r;
    },
    exec(id, params) {
      const p = params && typeof params === 'object' && !Array.isArray(params) && Object.keys(params).length ? params : null;
      return PC.call('engine.execute', { command: id, params: p });
    },
  };
  // Для своих скриптов и отладки из консоли: await photocraft.call('ui.inspect')
  window.photocraft = { control: PC.raw, call: PC.call, exec: PC.exec };

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const withTimeout = (p, ms, what) => Promise.race([p, sleep(ms).then(() => { throw new Error(what + ': нет ответа'); })]);
  const clip = (s, n) => (s.length > n ? s.slice(0, n) + '…[обрезано]' : s);
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const store = {
    get(k, d) { try { const v = localStorage.getItem('studio.' + k); return v === null ? d : JSON.parse(v); } catch { return d; } },
    set(k, v) { try { localStorage.setItem('studio.' + k, JSON.stringify(v)); } catch { /* приватный режим */ } },
  };

  // ------------------------------------------------------------------ русские названия
  let L = { text: {}, id: {} };
  const labelsLoaded = fetch(CFG.labels).then((r) => (r.ok ? r.json() : L)).then((j) => { L = j; }).catch(() => {});
  function ru(label) {
    if (!label) return '';
    if (L.text[label]) return L.text[label];
    const bare = label.replace(/…$/, '');
    if (bare !== label && L.text[bare]) return L.text[bare] + '…';
    return label;
  }
  const ruName = (c) => L.id[c.id] || ru(c.label);
  const ruPath = (c) => [...(c.menu || []).map(ru), ruName(c)].join(' › ');

  // >>> local-fonts >>> (общий для программ, которые подгружают шрифты по fonts/manifest.txt)
  // Шрифты с компьютера человека. Браузер (Chrome, Edge, Яндекс) отдаёт их после разрешения; редактор узнаёт о них
  // из того же списка fonts/manifest.txt, что и о шрифтах сборки: дописываем строки и отдаём файлы сами.
  const LocalFonts = (() => {
    const can = typeof window.queryLocalFonts === 'function';
    const faces = new Map();
    let names = [];
    const nativeFetch = window.fetch.bind(window);
    const granted = async () => { try { return (await navigator.permissions.query({ name: 'local-fonts' })).state === 'granted'; } catch { return false; } };
    async function read() {
      const list = await window.queryLocalFonts();
      faces.clear();
      const lines = [];
      list.forEach((f, i) => {
        if (!f.family || / \| |[\r\n]/.test(f.family + f.style)) return;
        const file = `fonts/local/${i}.ttf`;
        faces.set(file, f);
        lines.push(`${f.family} | ${f.style || 'Regular'} | ${file} | Latn`);
      });
      names = [...new Set(list.map((f) => f.family))];
      return lines;
    }
    window.fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : (input && input.url) || String(input);
      const at = url.indexOf('fonts/');
      if (at < 0) return nativeFetch(input, init);
      const path = url.slice(at).split('?')[0];
      if (faces.has(path)) return new Response(await faces.get(path).blob(), { status: 200, headers: { 'Content-Type': 'font/ttf' } });
      if (path !== 'fonts/manifest.txt') return nativeFetch(input, init);
      const r = await nativeFetch(input, init);
      const text = r.ok ? await r.text() : '';
      let extra = [];
      // Не дольше трёх секунд: редактор ждёт список.
      try { if (can && await granted()) extra = await Promise.race([read(), sleep(3000).then(() => [])]); } catch { extra = []; }
      const have = new Set(text.split('\n').map((l) => l.split(' | ')[0].trim()));
      extra = extra.filter((l) => !have.has(l.split(' | ')[0]));
      if (!text && !extra.length) return new Response('', { status: 404 });
      return new Response(text + '\n' + extra.join('\n') + '\n', { status: 200, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
    };
    return {
      can, granted, count: () => names.length,
      /** Спрашивает разрешение (нужен щелчок человека). Возвращает число семейств. */
      ask: async () => { await read(); return names.length; },
    };
  })();
  // <<< local-fonts <<<

  // ------------------------------------------------------------------ поиск команд
  let catalog = null;
  let catalogAt = 0;
  async function commands() {
    if (!catalog || Date.now() - catalogAt > 3000) {
      catalog = await PC.call('engine.commands');
      catalogAt = Date.now();
    }
    return catalog;
  }
  // Частые просьбы → слова, которыми такие команды называются.
  const SYN = [
    [/фон|задн/, 'background subject remove select'], [/ярч|светл|темн|ярк|экспоз/, 'brightness contrast levels curves exposure shadows highlights'],
    [/контраст/, 'contrast curves levels'], [/обрез|кадр/, 'crop trim'], [/поверн|разверн|наклон/, 'rotate'],
    [/отраз|зеркал/, 'flip'], [/размер|уменьш|увелич|разрешен/, 'image size canvas size'], [/ч\/?б|черно|чёрно|серы|обесцвет/, 'black white desaturate grayscale'],
    [/резк/, 'sharpen unsharp smart'], [/размы/, 'blur gaussian'], [/шум|зерн/, 'noise'], [/текст|надпис|шрифт/, 'type text character'],
    [/слой|сло[ия]/, 'layer'], [/маск/, 'mask'], [/выдел/, 'select selection'], [/инверт|негатив/, 'invert'],
    [/оттен|насыщ|цвет/, 'hue saturation color balance vibrance'], [/сохран/, 'save'], [/экспорт/, 'export'], [/откр/, 'open'],
    [/нов|созд/, 'new'], [/отмен/, 'undo'], [/тен/, 'shadow'], [/обвод/, 'stroke'], [/залив/, 'fill'], [/градиент/, 'gradient'],
    [/виньет/, 'vignette lens correction'], [/ретуш|кож|прыщ|морщ/, 'healing spot surface blur'], [/красн.*глаз/, 'red eye'],
    [/объедин|свест|слить/, 'merge flatten'], [/дубл|копи/, 'duplicate copy'], [/холст/, 'canvas'], [/автомат|авто/, 'auto'],
    [/уровн/, 'levels'], [/кривы/, 'curves'], [/фильтр/, 'filter'], [/стил|эффект/, 'layer style effects'],
  ];
  const norm = (s) => String(s || '').toLowerCase().replace(/ё/g, 'е');
  async function findCommands(query) {
    const all = await commands();
    await labelsLoaded;
    const q = norm(query).trim();
    if (!q) return { results: [], hint: 'Пустой запрос' };
    const terms = new Set(q.split(/[^\p{L}\p{N}.]+/u).filter((t) => t.length > 1));
    for (const [re, words] of SYN) if (re.test(q)) words.split(' ').forEach((w) => terms.add(w));
    const scored = [];
    for (const c of all) {
      if (DENY.test(c.id)) continue;
      const name = norm(ruName(c));
      const en = norm(c.label);
      const path = norm((c.menu || []).map(ru).join(' ') + ' ' + (c.menu || []).join(' '));
      const id = norm(c.id);
      const kw = norm(c.keywords);
      let s = 0;
      if (name === q || en === q) s += 20;
      else if (name.includes(q) || en.includes(q)) s += 10;
      for (const t of terms) {
        if (name.includes(t)) s += name.startsWith(t) ? 7 : 5;
        if (en.includes(t)) s += en.startsWith(t) ? 6 : 4;
        if (id.includes(t)) s += 3;
        if (kw.includes(t)) s += 3;
        if (path.includes(t)) s += 1;
      }
      if (s > 0) scored.push([s + (c.enabled ? 1 : 0) + ((c.menu || []).length ? 1 : 0), c]);
    }
    scored.sort((a, b) => b[0] - a[0]);
    const results = scored.slice(0, 10).map(([, c]) => ({
      id: c.id,
      name: ruName(c),
      menu: ruPath(c),
      shortcut: c.shortcut || undefined,
      enabled: !!c.enabled,
      why_disabled: c.enabled ? undefined : (c.disabledReason || undefined),
      needs_document: c.needsDocument || undefined,
      params: c.params ? clip(String(c.params), 500) : undefined,
    }));
    return results.length ? { results } : { results: [], hint: 'Ничего не найдено. Попробуй другие слова, можно по-английски (например: curves, crop, gaussian blur).' };
  }

  // ------------------------------------------------------------------ состояние и снимок экрана
  async function snapshot() {
    const ui = await PC.call('ui.inspect');
    const d = ui.document;
    const state = { tool: ui.tool };
    if (d) {
      state.document = {
        name: d.name, width: d.width, height: d.height, mode: d.mode, depth: d.depth, resolution: d.resolution,
        hasSelection: d.hasSelection, selectionBounds: d.selectionBounds || undefined,
        activeLayer: d.activeLayer, canUndo: d.canUndo, canRedo: d.canRedo,
        lastSteps: Array.isArray(d.history) ? d.history.slice(-5).map((h) => (h && (h.name || h.label)) || h) : undefined,
      };
      try {
        const layers = await PC.exec('layer.list', { flat: true });
        const rows = Array.isArray(layers) ? layers : (layers && layers.layers) || [];
        state.layers = rows.slice(0, 40).map((l) => ({
          id: l.id, name: l.name, kind: l.kind, visible: l.visible, active: l.active || undefined, selected: l.selected || undefined, depth: l.depth || undefined,
        }));
        if (rows.length > 40) state.layersMore = rows.length - 40;
        // Что написано в текстовых слоях и где они: по именам «1», «2» строку не найти.
        const texts = state.layers.filter((l) => l.kind === 'Type').slice(0, 15);
        for (const l of texts) {
          const t = await PC.exec('type.info', { layer: l.id }).catch(() => null);
          if (t) { l.text = clip(String(t.text || ''), 200); l.bounds = t.bounds; }
        }
      } catch { /* слоёв нет — ничего */ }
    } else {
      state.document = null;
      state.note = 'Документ не открыт';
    }
    if (Array.isArray(ui.dialogs) && ui.dialogs.length) {
      state.dialogs = ui.dialogs.map((g) => ({ id: g.id, kind: g.kind, title: g.title, fields: g.fields }));
    }
    if (ui.statusError || ui.status) state.status = ui.statusError || ui.status;
    return state;
  }

  function downscale(src) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => {
        const k = Math.min(1, CFG.screenshotMax / Math.max(img.width, img.height));
        const c = document.createElement('canvas');
        c.width = Math.max(1, Math.round(img.width * k));
        c.height = Math.max(1, Math.round(img.height * k));
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        resolve(c.toDataURL('image/jpeg', 0.72).split(',')[1]);
      };
      img.onerror = () => reject(new Error('не удалось прочитать снимок'));
      img.src = src;
    });
  }
  // Снимок экрана. В браузере ui.screenshot не поддерживается (eframe не умеет), а холст
  // WebGL/WebGPU очищается после показа кадра. Поэтому читаем его сразу после того, как
  // редактор нарисовал кадр: оборачиваем requestAnimationFrame и снимаем в том же такте.
  let frameWaiters = [];
  const origRAF = window.requestAnimationFrame.bind(window);
  window.requestAnimationFrame = (cb) => origRAF((t) => {
    cb(t);
    if (!frameWaiters.length) return;
    const waiters = frameWaiters;
    frameWaiters = [];
    let url = null;
    try { url = document.getElementById('photocraft_canvas').toDataURL('image/png'); } catch { /* холст недоступен */ }
    waiters.forEach((w) => w(url));
  });
  const nextFrame = () => new Promise((resolve) => { frameWaiters.push(resolve); });
  // Однотонный снимок — значит, попали между кадрами.
  function looksBlank(src) {
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => {
        const c = document.createElement('canvas');
        c.width = 48; c.height = 32;
        const g = c.getContext('2d');
        g.drawImage(img, 0, 0, 48, 32);
        const d = g.getImageData(0, 0, 48, 32).data;
        const seen = new Set();
        for (let i = 0; i < d.length && seen.size < 6; i += 4 * 5) seen.add(d[i] + ',' + d[i + 1] + ',' + d[i + 2] + ',' + d[i + 3]);
        resolve(seen.size < 4);
      };
      img.onerror = () => resolve(true);
      img.src = src;
    });
  }
  async function screenshot() {
    if (!PC.ready()) return null;
    for (let attempt = 0; attempt < 4; attempt++) {
      // Любой запрос к редактору заставляет его нарисовать новый кадр.
      PC.raw('jobs.list').catch(() => {});
      const url = await Promise.race([nextFrame(), sleep(1500).then(() => null)]);
      if (url && !(await looksBlank(url))) {
        try { return await downscale(url); } catch { return null; }
      }
    }
    return null;
  }

  // ------------------------------------------------------------------ интерфейс
  const ICON = {
    gear: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3M5.3 5.3l2.1 2.1M16.6 16.6l2.1 2.1M5.3 18.7l2.1-2.1M16.6 7.4l2.1-2.1"/></svg>',
    spark: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l1.9 4.6L18.5 9.5l-4.6 1.9L12 16l-1.9-4.6L5.5 9.5l4.6-1.9z"/><path d="M19 15l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8z"/></svg>',
    bulb: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18h6M10 21h4M12 3a6 6 0 0 0-3.5 10.9c.6.5 1 1.2 1 2.1h5c0-.9.4-1.6 1-2.1A6 6 0 0 0 12 3z"/></svg>',
    hand: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M14 4l6 6-9 9H5v-6z"/><path d="M12.5 5.5l6 6"/></svg>',
    sun: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>',
    palette: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22a10 10 0 1 1 10-10c0 2.8-2.2 4-4 4h-2.2a2 2 0 0 0-1.4 3.4A1.6 1.6 0 0 1 12 22z"/><circle cx="7.5" cy="10.5" r="1.2"/><circle cx="12" cy="7.5" r="1.2"/><circle cx="16.5" cy="10.5" r="1.2"/></svg>',
    moon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z"/></svg>',
    close: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M13 5l7 7-7 7M5 5l7 7-7 7"/></svg>',
    eye: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>',
    send: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h13M13 6l6 6-6 6"/></svg>',
    stop: '<svg viewBox="0 0 24 24" fill="currentColor"><rect x="7" y="7" width="10" height="10" rx="2"/></svg>',
    // Мозг — контур из набора Tabler Icons (MIT), нарисованный градиентом #st-brain-grad.
    brain: '<svg class="st-brain-svg" viewBox="0 0 24 24" fill="none" stroke="url(#st-brain-grad)" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M15.5 13a3.5 3.5 0 0 0 -3.5 3.5v1a3.5 3.5 0 0 0 7 0v-1.8"/><path d="M8.5 13a3.5 3.5 0 0 1 3.5 3.5v1a3.5 3.5 0 0 1 -7 0v-1.8"/><path d="M17.5 16a3.5 3.5 0 0 0 0 -7h-.5"/><path d="M19 9.3v-2.8a3.5 3.5 0 0 0 -7 0"/><path d="M6.5 16a3.5 3.5 0 0 1 0 -7h.5"/><path d="M5 9.3v-2.8a3.5 3.5 0 0 1 7 0v10"/></svg>',
    expand: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5"/></svg>',
    shrink: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M9 4v5H4M20 9h-5V4M15 20v-5h5M4 15h5v5"/></svg>',
    folder: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>',
    file: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4"/></svg>',
    x: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>',
    bolt: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M13 3l-8 11h6l-1 7 8-11h-6z"/></svg>',
  };
  // Живой контур: мозг градиентом и три точки на орбите, пока помощник работает.
  const BRAIN = `${ICON.brain}<b class="st-orbit" aria-hidden="true"><i></i><i></i><i></i></b>`;

  const root = document.createElement('div');
  root.id = 'studio-root';
  root.dataset.theme = 'light';
  root.innerHTML = `
    <svg width="0" height="0" style="position:absolute" aria-hidden="true"><defs><linearGradient id="st-brain-grad" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#8fa2ff"/><stop offset=".55" stop-color="#9b7cf0"/><stop offset="1" stop-color="#ff77c6"/></linearGradient></defs></svg>
    <div class="st-veil" aria-hidden="true"></div>
    <div class="st-drop" aria-hidden="true"><span>Отпустите, чтобы открыть в редакторе</span></div>
    <aside class="st-panel" aria-label="Помощник">
      <div class="st-top"><b>AI Фото</b><button type="button" class="st-ver" data-ref="ver" hidden><i></i><span></span></button><button type="button" class="st-home" data-ref="homeBtn" title="В панель управления" aria-label="Домой, в панель управления"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2.8 1.9 11.6h2.9v8.2c0 .7.5 1.2 1.2 1.2h4v-6.2h4V21h4c.7 0 1.2-.5 1.2-1.2v-8.2h2.9z"/></svg></button></div>
      <header class="st-head">
        <div class="st-logo st-brain st-raised-sm" aria-hidden="true">${BRAIN}</div>
        <div class="st-title"><b>Помощник</b><small data-ref="sub">Загрузка редактора…</small></div>
        <button class="st-icon-btn" data-ref="filesBtn" title="Мои файлы (на сервере)" aria-label="Мои файлы">${ICON.folder}</button>
        <button class="st-icon-btn" data-ref="fullBtn" title="Во весь экран (F11): Ctrl+T, Ctrl+N, Ctrl+W работают в редакторе, а не в браузере" aria-label="Во весь экран">${ICON.expand}</button>
        <button class="st-icon-btn" data-ref="barBtn" title="Быстрая строка (Ctrl+Shift+Пробел)" aria-label="Быстрая строка">${ICON.bolt}</button>
        <div class="st-theme-wrap">
          <button class="st-icon-btn" data-ref="theme" title="Тема оформления" aria-label="Тема оформления" aria-haspopup="menu" aria-expanded="false">${ICON.palette}</button>
          <div class="st-theme-menu" data-ref="themeMenu" role="menu" hidden></div>
        </div>
        <button class="st-icon-btn" data-ref="hide" title="Свернуть панель" aria-label="Свернуть панель">${ICON.close}</button>
      </header>
      <div class="st-seg st-pressed" role="group" aria-label="Режим помощника">
        <button data-mode="advice" aria-pressed="true">${ICON.bulb}Совет</button>
        <button data-mode="act" aria-pressed="false">${ICON.hand}Сделай</button>
      </div>
      <div class="st-mode-hint" data-ref="hint"></div>
      <div class="st-log" data-ref="log" role="log" aria-live="polite"></div>
      <div class="st-composer">
        <div class="st-input st-pressed">
          <button class="st-icon-btn" data-ref="eye" aria-pressed="true" title="Показывать помощнику экран" aria-label="Показывать помощнику экран">${ICON.eye}</button>
          <textarea data-ref="input" rows="1" placeholder="Спросите или попросите…" aria-label="Сообщение помощнику"></textarea>
          <button class="st-send" data-ref="send" title="Отправить (Enter)" aria-label="Отправить">${ICON.send}</button>
        </div>
        <div class="st-foot"><span>Ctrl+Z — отменить</span><span class="st-agent-wrap"><button data-ref="agentBtn" title="Сколько шагов подряд делать и спрашивать ли перед удалением" aria-haspopup="menu" aria-expanded="false">${ICON.gear}Настройки</button><span class="st-theme-menu st-agent-menu" data-ref="agentMenu" role="menu" hidden></span></span><button data-ref="clear">Новый разговор</button></div>
      </div>
    </aside>
    <div class="st-files" data-ref="files" role="dialog" aria-modal="true" aria-label="Мои файлы" hidden>
      <div class="st-files-box">
        <header class="st-files-head">
          <b>Мои файлы</b><small data-ref="filesWho"></small>
          <button class="st-icon-btn" data-ref="filesClose" title="Закрыть (Esc)" aria-label="Закрыть">${ICON.x}</button>
        </header>
        <div class="st-files-tools">
          <input data-ref="filesSearch" type="search" placeholder="Поиск по имени" aria-label="Поиск по имени">
          <button class="st-mini" data-ref="filesNew">Новый документ</button>
          <button class="st-mini" data-ref="filesUpload" title="Открыть файл с этого компьютера: .psd, .psb, .ora, .kra, .png, .jpg, .tif…">С компьютера…</button>
        </div>
        <div class="st-files-list" data-ref="filesList"></div>
        <footer class="st-files-foot">
          <span data-ref="filesCurrent"></span>
          <button class="st-mini" data-ref="filesDownload" title="Скачать открытый документ на этот компьютер (.psd)">На компьютер</button>
          <button class="st-mini" data-ref="filesSaveAs">Сохранить как…</button>
          <button class="st-mini primary" data-ref="filesSave" title="Ctrl+S">Сохранить</button>
        </footer>
      </div>
    </div>
    <div class="st-ask" data-ref="ask" role="dialog" aria-modal="true" hidden>
      <form class="st-ask-box">
        <b data-ref="askTitle"></b>
        <input data-ref="askInput" type="text" maxlength="120" aria-label="Имя файла">
        <small data-ref="askNote"></small>
        <div class="st-row"><button type="button" class="st-mini" data-ref="askCancel">Отмена</button><button type="button" class="st-mini" data-ref="askAlt" hidden></button><button type="submit" class="st-mini primary" data-ref="askOk">Сохранить</button></div>
      </form>
    </div>
    <button type="button" class="st-fab-home" data-ref="fabHome" title="В панель управления" aria-label="Домой, в панель управления"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2.8 1.9 11.6h2.9v8.2c0 .7.5 1.2 1.2 1.2h4v-6.2h4V21h4c.7 0 1.2-.5 1.2-1.2v-8.2h2.9z"/></svg></button>
    <button class="st-fab st-brain" data-ref="fab" title="Помощник" aria-label="Открыть помощника">${BRAIN}<span class="st-badge" aria-hidden="true"></span></button>
    <div class="st-bar" data-ref="bar" role="dialog" aria-label="Быстрая строка помощника">
      <div class="st-bar-answer" data-ref="barAnswer"></div>
      <div class="st-bar-row">
        <button class="st-bar-mode" data-ref="barMode" title="Режим: Совет или Сделай"></button>
        <input data-ref="barInput" type="text" placeholder="Что сделать с фото? Enter — отправить, Esc — закрыть" aria-label="Запрос помощнику">
        <button class="st-send" data-ref="barSend" aria-label="Отправить">${ICON.send}</button>
      </div>
    </div>`;
  const $ = (name) => root.querySelector(`[data-ref="${name}"]`);
  $('homeBtn').onclick = $('fabHome').onclick = () => { location.href = CFG.homeUrl; };
  const log = $('log');
  const input = $('input');

  // Клавиши, набранные в панели, не должны доходить до редактора (иначе «B» выберет кисть).
  for (const type of ['keydown', 'keyup', 'keypress', 'paste', 'copy', 'cut']) {
    root.addEventListener(type, (e) => e.stopPropagation());
  }
  // Окно с именем закрылось: клавиатура снова у редактора.
  function backToEditor() {
    setTimeout(() => {
      const a = document.activeElement;
      if (a && a !== document.body && !root.contains(a)) return;
      const c = [...document.querySelectorAll('canvas')].filter((x) => !root.contains(x)).sort((x, y) => y.clientWidth * y.clientHeight - x.clientWidth * x.clientHeight)[0];
      if (!c) return;
      if (c.tabIndex < 0 && !c.hasAttribute('tabindex')) c.tabIndex = 0;
      c.focus({ preventScroll: true });
    }, 0);
  }
  // Щелчок по редактору возвращает ему клавиатуру: иначе Delete, Ctrl+Z и горячие клавиши попадали в поле помощника.
  document.addEventListener('pointerdown', (e) => {
    const c = e.target;
    if (!(c instanceof HTMLCanvasElement) || root.contains(c) || !root.contains(document.activeElement)) return;
    document.activeElement.blur();
    if (c.tabIndex < 0 && !c.hasAttribute('tabindex')) c.tabIndex = 0;
    c.focus({ preventScroll: true });
  }, true);

  let mode = store.get('mode2', CFG.defaultMode === 'advice' ? 'advice' : 'act');
  let attachScreen = store.get('eye', true);
  let busy = false;
  let stopRequested = false;
  let convo = [];

  const HINTS = {
    advice: 'Объясняю и подсказываю, ничего не меняю в документе.',
    act: 'Делаю сам: нажимаю команды и настраиваю диалоги. Всё отменяется Ctrl+Z.',
  };
  // Модель видит всю переписку. Если раньше она писала «я в режиме Совет», то по инерции продолжает
  // так отвечать и после переключения. Поэтому смена режима отмечается прямо в разговоре,
  // а каждое сообщение пользователя несёт текущий режим.
  const MODE_NOTE = {
    act: '[Режим переключён на «Сделай». Теперь ты сам выполняешь просьбы инструментами (find_commands, run_command, open_command…). Всё, что ты раньше писал про режим «Совет», больше не действует.]',
    advice: '[Режим переключён на «Совет». Теперь только объясняй и подсказывай, ничего не меняй в документе.]',
  };
  const MODE_TAG = {
    act: '[Режим сейчас: «Сделай» — выполни это сам, инструментами]',
    advice: '[Режим сейчас: «Совет» — объясни, как сделать, ничего не меняя]',
  };
  function setMode(m) {
    const next = m === 'act' ? 'act' : 'advice';
    if (next !== mode && convo.length) convo.push({ role: 'user', content: MODE_NOTE[next] });
    mode = next;
    store.set('mode2', mode);
    root.querySelectorAll('.st-seg button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.mode === mode)));
    $('hint').textContent = HINTS[mode];
    const bm = root.querySelector('[data-ref="barMode"]');
    if (bm) bm.textContent = mode === 'act' ? 'Сделай' : 'Совет';
  }
  function setEye(on) {
    attachScreen = !!on;
    store.set('eye', attachScreen);
    $('eye').setAttribute('aria-pressed', String(attachScreen));
    $('eye').title = attachScreen ? 'Помощник видит экран' : 'Помощник не видит экран';
  }
  function setOpen(open) {
    root.classList.toggle('open', open);
    document.body.classList.toggle('studio-open', open);
    setTimeout(syncBackdrop, 60);
    setTimeout(syncBackdrop, 400);
    store.set('open', open);
    // eframe подхватывает новый размер canvas на следующем кадре
    window.dispatchEvent(new Event('resize'));
    if (open) { setTimeout(() => input.focus(), 200); root.classList.remove('has-hints'); }
  }
  function setBusy(on) {
    busy = on;
    root.classList.toggle('busy', on);
    $('send').innerHTML = on ? ICON.stop : ICON.send;
    $('send').title = on ? 'Остановить' : 'Отправить (Enter)';
  }
  function scroll() { log.scrollTop = log.scrollHeight; }

  function format(text) {
    // Строки списка «- …» / «* …» — с точкой; короткая строка, оканчивающаяся двоеточием, — заголовок.
    text = text.trim().split('\n').map((line) => {
      const li = line.match(/^\s*(?:[-*•]|\d+[.)])\s+(.*)$/);
      if (li) return '\u0001' + (/^\s*\d/.test(line) ? line.trim().match(/^\d+[.)]/)[0] + ' ' : '• ') + li[1] + '\u0002';
      const head = line.match(/^\s*(?:#{1,4}\s*)?\**([^*:]{2,60}):\**\s*$/);
      if (head) return '\u0003' + head[1] + ':\u0004';
      return line.replace(/^#{1,4}\s+/, '');
    }).join('\n').replace(/\u0002\n/g, '\u0002');  // пункт списка — блок: перенос после него лишний
    let h = esc(text);
    h = h.replace(/`([^`\n]+)`/g, '<code>$1</code>');
    h = h.replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>');
    h = h.replace(/\((Ctrl|Shift|Alt|Cmd|⌘|⇧|⌥)([^)\n]{0,24})\)/g, '(<kbd>$1$2</kbd>)');
    // «Изображение › Коррекция › Кривые» — путь в меню
    // Сегменты — слова через одиночные пробелы: конечный пробел не должен «съедать» разделитель.
    const C = '[^\\s›«»"():.,!?;<>&]';
    const word = `${C}+`;
    const path = new RegExp(`([А-ЯЁA-Z]${C}*(?: ${word}){0,2}(?: › ${word}(?: ${word}){0,3}){1,4})`, 'g');
    h = h.replace(path, '<span class="st-path">$1</span>');
    h = h.replace(/\u0001/g, '<span class="st-li">').replace(/\u0002/g, '</span>')
      .replace(/\u0003/g, '<span class="st-h">').replace(/\u0004/g, '</span>');
    return h;
  }
  function add(el) { log.querySelector('.st-empty')?.remove(); log.appendChild(el); scroll(); return el; }
  function msg(cls, html) { const d = document.createElement('div'); d.className = 'st-msg ' + cls; d.innerHTML = html; return add(d); }
  function typing(on) {
    log.querySelector('.st-typing')?.remove();
    if (on) { const t = document.createElement('div'); t.className = 'st-typing st-raised-sm'; t.innerHTML = '<i></i><i></i><i></i>'; add(t); }
  }

  const ACTION_TEXT = {
    find_commands: (a) => ['Ищу команду', a.query],
    get_state: () => ['Смотрю состояние документа', ''],
    look_at_screen: () => ['Смотрю на экран', ''],
    look_at_image: () => ['Смотрю на снимок', ''],
    remove_object: (a) => ['Убираю с фото', String(a.what || '')],
    remove_background: () => ['Убираю фон', ''],
    select_area: (a) => ['Выделяю', String(a.what || '')],
    select_tool: (a) => ['Инструмент', a.tool],
    set_dialog_field: (a) => ['Поле диалога', `${a.field} = ${JSON.stringify(a.value)}`],
    confirm_dialog: () => ['Нажимаю OK', ''],
    cancel_dialog: () => ['Отменяю диалог', ''],
    undo: (a) => ['Отменяю', `${a.steps || 1} шаг(а)`],
  };
  function card(name, args, label) {
    const d = document.createElement('div');
    const [title, detail] = label || (ACTION_TEXT[name] ? ACTION_TEXT[name](args) : [name, '']);
    d.className = 'st-act' + (READ_TOOLS.has(name) ? ' read' : '');
    d.innerHTML = `<span class="st-dot"></span><div class="st-act-text"><b>${esc(title)}</b>${detail ? `<small>${esc(detail)}</small>` : ''}</div>`;
    return add(d);
  }
  // Ошибки редактора приходят по-английски: человеку — словами, модели — как есть.
  function ruError(text) {
    const t = String(text || '');
    if (/no (active |open )?(document|drawing|workbook|presentation|project|session)|document (is )?not open/i.test(t)) return 'Сначала откройте файл';
    if (/no (active )?selection|nothing (is )?selected|needs a selection/i.test(t)) return 'Сначала нужно что-то выделить';
    if (/is disabled|not available|unavailable|cannot run now/i.test(t)) return 'Эта команда сейчас недоступна';
    if (/invalid param|missing param|unknown param|must be|expected/i.test(t) && !/[а-яё]/i.test(t)) return 'Не подошли настройки команды, пробую иначе';
    if (/unknown command|no such command|not found/i.test(t) && !/[а-яё]/i.test(t)) return 'Такой команды нет, ищу другую';
    return t;
  }
  function cardResult(d, ok, error, undoable) {
    if (!ok) {
      d.classList.add('fail');
      const s = d.querySelector('small') || d.querySelector('.st-act-text').appendChild(document.createElement('small'));
      s.textContent = ruError(error);
      s.title = String(error || '');
      return;
    }
    if (undoable) {
      const b = document.createElement('button');
      b.className = 'st-mini';
      b.textContent = 'Отменить';
      b.onclick = async () => {
        b.disabled = true;
        try { await PC.exec('edit.undo'); b.textContent = 'Отменено'; } catch (e) { b.textContent = 'Не вышло'; b.title = e.message; }
      };
      d.appendChild(b);
    }
  }
  // ------------------------------------------------------------------ настройки помощника
  // Сколько шагов подряд делать в «Сделай» (потом — кнопка «Продолжить») и спрашивать ли перед
  // удалением, закрытием, сбросом. Хранятся в этом браузере; меню — «Настройки» внизу панели.
  const STEP_CHOICES = [10, 30, 50, 100, 0]; // 0 — без ограничений
  const stepSetting = () => { const v = Number(store.get('agentSteps', CFG.maxSteps)); return Number.isFinite(v) && v >= 0 ? v : CFG.maxSteps; };
  const agentSteps = () => (stepSetting() > 0 ? stepSetting() : Infinity);
  const askBeforeRisky = () => store.get('agentConfirm', true) !== false;
  function renderAgentMenu() {
    const menu = $('agentMenu');
    if (!menu) return;
    const cur = stepSetting();
    menu.innerHTML = '<div class="st-menu-title">Шагов подряд в «Сделай»</div>'
      + STEP_CHOICES.map((n) => `<button role="menuitemradio" aria-checked="${n === cur}" data-steps="${n}">${n ? n : 'Без ограничений'}</button>`).join('')
      + '<hr><label class="st-menu-check"><input type="checkbox" data-k="agentConfirm"' + (askBeforeRisky() ? ' checked' : '') + '><span>Спрашивать перед удалением, закрытием и сбросом</span></label>'
      + '<label class="st-menu-check"><input type="checkbox" data-k="agentLook"' + (store.get('agentLook', true) ? ' checked' : '') + '><span>Смотреть на результат после каждой серии шагов (если включён «глаз»)</span></label>'
      + (LocalFonts.can ? `<button class="st-mini" data-fonts>${LocalFonts.count() ? 'Шрифты компьютера подключены: ' + LocalFonts.count() : 'Подключить шрифты моего компьютера'}</button>` : '');
    const fontsBtn = menu.querySelector('[data-fonts]');
    if (fontsBtn) fontsBtn.onclick = async () => {
      try {
        const had = LocalFonts.count();
        const n = await LocalFonts.ask();
        if (!n) { toast('Браузер не дал доступа к шрифтам. Разрешите «Шрифты» для этого сайта в настройках браузера (значок слева от адреса).', true); return; }
        renderAgentMenu();
        if (!had) msg('note', `Шрифты вашего компьютера подключены: семейств — ${n}. Они появятся в списке после обновления страницы (F5); несохранённую работу сначала сохраните. Дальше — сами при каждом открытии.`);
      } catch (e) { toast('Не удалось подключить шрифты: ' + e.message, true); }
    };
    menu.querySelectorAll('[data-steps]').forEach((b) => { b.onclick = () => { store.set('agentSteps', Number(b.dataset.steps)); renderAgentMenu(); }; });
    menu.querySelectorAll('input[data-k]').forEach((c) => { c.onchange = () => store.set(c.dataset.k, c.checked); });
  }
  function toggleAgentMenu(open) {
    const menu = $('agentMenu');
    if (!menu) return;
    const show = open == null ? menu.hidden : open;
    if (show) renderAgentMenu();
    menu.hidden = !show;
    $('agentBtn').setAttribute('aria-expanded', String(show));
  }
  function initAgentMenu() {
    const btn = $('agentBtn');
    if (!btn) return;
    btn.onclick = (e) => { e.stopPropagation(); toggleAgentMenu(); };
    document.addEventListener('pointerdown', (e) => {
      const menu = $('agentMenu');
      if (menu && !menu.hidden && !menu.contains(e.target) && e.target !== btn && !btn.contains(e.target)) toggleAgentMenu(false);
    }, true);
  }
  let allowAllThisTurn = false;
  let autoAllowNoted = false;
  function confirmAction(text) {
    if (!askBeforeRisky() || allowAllThisTurn) {
      if (!autoAllowNoted) {
        autoAllowNoted = true;
        msg('note', 'Необратимые действия выполняю без вопроса — так выбрано. Вернуть вопросы: «Настройки» внизу панели. Отменить шаг — Ctrl+Z.');
      }
      return Promise.resolve(true);
    }
    return new Promise((resolve) => {
      const d = document.createElement('div');
      d.className = 'st-confirm st-raised';
      d.innerHTML = `<p>${esc(text)}</p>`
        + '<label class="st-confirm-check"><input type="checkbox"> Больше не спрашивать (вернуть — «Настройки» внизу панели)</label>'
        + '<div class="st-row"><button class="st-mini danger" data-a="no">Не надо</button>'
        + '<button class="st-mini" data-a="all" title="Не спрашивать до конца этой просьбы">Разрешать всё в этой задаче</button>'
        + '<button class="st-mini" data-a="yes">Разрешить</button></div>';
      add(d);
      d.querySelectorAll('button').forEach((b) => {
        b.onclick = () => {
          const yes = b.dataset.a !== 'no';
          if (yes && d.querySelector('input').checked) store.set('agentConfirm', false);
          if (b.dataset.a === 'all') allowAllThisTurn = true;
          d.remove();
          resolve(yes);
        };
      });
    });
  }

  function showEmpty() {
    log.innerHTML = `<div class="st-empty">
      <h3>Чем помочь?</h3>
      <p>Спросите, где найти функцию, или попросите сделать что-то за вас.</p>
      <div class="st-chips">
        <button class="st-chip">Как вырезать объект из фона?</button>
        <button class="st-chip" data-act="1">Сделай фото ярче и контрастнее</button>
        <button class="st-chip" data-act="1">Обрежь до квадрата</button>
        <button class="st-chip">Что делают «Кривые»?</button>
        <button class="st-chip" data-hints="1">Подсказки к этому фото</button>
      </div></div>`;
    log.querySelectorAll('.st-chip').forEach((c) => {
      c.onclick = () => {
        if (c.dataset.hints) { suggestHints(true); return; }
        if (c.dataset.act) setMode('act');
        input.value = c.textContent;
        send();
      };
    });
  }

  // ------------------------------------------------------------------ инструменты для модели
  async function topDialog() {
    const ui = await PC.call('ui.inspect');
    const list = ui.dialogs || [];
    if (!list.length) throw new Error('Нет открытого диалога');
    return list[list.length - 1];
  }
  async function commandById(id) {
    const c = (await commands()).find((x) => x.id === id);
    if (!c) throw new Error(`Нет команды «${id}». Найди нужную через find_commands.`);
    if (DENY.test(id)) throw new Error('Эту команду помощнику выполнять нельзя.');
    return c;
  }
  const short = (v) => (v === undefined || v === null ? { ok: true } : { ok: true, result: v });

  // Журнал редактора: с какого места помощник (или подсказка) начал менять документ.
  // «Запомни как действие» сохраняет всё, что выполнилось с этого места (actions.fromJournal).
  let actRanges = [];
  let turnFrom = null;
  let turnRange = null;
  async function journalLength() {
    try { const ui = await PC.call('ui.inspect'); return ui.session && Number.isInteger(ui.session.journalLength) ? ui.session.journalLength : null; } catch { return null; }
  }
  function markActing() {
    if (turnRange || turnFrom === null) return;
    turnRange = { from: turnFrom };
    actRanges.push(turnRange);
  }
  async function saveAction(name, from) {
    return PC.exec('actions.fromJournal', { name, from });
  }
  async function applyActionToAll(name) {
    const ui = await PC.call('ui.inspect');
    const docs = (ui.session && ui.session.documents) || [];
    const active = ui.session ? ui.session.active : null;
    const results = [];
    for (const doc of docs) {
      try {
        await PC.call('ui.menu.invoke', { id: 'window.document.' + doc.index });
        const r = await PC.exec('actions.play', { action: name });
        results.push({ document: doc.name, ran: r && r.ran, failed: r && r.failed ? r.failed.error : undefined });
      } catch (e) {
        results.push({ document: doc.name, failed: e.message });
      }
    }
    if (active !== null && active !== undefined) await PC.call('ui.menu.invoke', { id: 'window.document.' + active }).catch(() => {});
    return results;
  }
  // Под ответом, после которого документ изменился: «Запомнить как действие».
  function offerRemember(range) {
    const row = document.createElement('div');
    row.className = 'st-remember';
    row.innerHTML = '<button class="st-mini">Запомнить как действие</button>';
    row.querySelector('button').onclick = () => {
      row.innerHTML = '<input class="st-name" maxlength="80" placeholder="Название, например «Фото для каталога»"><button class="st-mini">Сохранить</button>';
      const field = row.querySelector('input');
      field.focus();
      const save = async () => {
        const name = field.value.trim();
        if (!name) { field.focus(); return; }
        try {
          const r = await saveAction(name, range.from);
          row.innerHTML = `<span class="st-saved">Экшен «${esc(r.action)}» сохранён: ${r.steps} шаг(а) · Окно › Экшены</span><button class="st-mini">Применить ко всем открытым</button>`;
          row.querySelector('button').onclick = async (ev) => {
            ev.target.disabled = true;
            const res = await applyActionToAll(r.action);
            const bad = res.filter((x) => x.failed);
            ev.target.textContent = bad.length ? `Готово, с ошибками: ${bad.length}` : `Применено: ${res.length}`;
          };
        } catch (e) {
          toast('Не удалось сохранить: ' + e.message, true);
        }
      };
      row.querySelector('button').onclick = save;
      field.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); save(); } });
    };
    add(row);
  }

  // Ответ команды для модели: без точек контуров и прочих длинных подробностей — они съедают память разговора.
  function compact(r) {
    if (!r || typeof r !== 'object') return r;
    const text = JSON.stringify(r, (k, v) => (['path', 'live', 'knots', 'subpaths', 'png', 'data'].includes(k) && v && typeof v === 'object' ? undefined : v));
    return text.length > 1500 ? clip(text, 1500) : JSON.parse(text);
  }
  // Модель часто добавляет параметр, которого у команды нет (обычно name). Из-за этого не должно пропадать всё
  // действие: лишнее убираем и говорим об этом модели, имя слою даём отдельно.
  async function execLenient(id, params) {
    const p = params && typeof params === 'object' && !Array.isArray(params) ? { ...params } : null;
    const dropped = [];
    for (;;) {
      try {
        const r = await PC.exec(id, p);
        // Шрифт сборки догружается при первом обращении: ждём его, иначе снимок и экспорт выйдут с другим шрифтом.
        if (r && Array.isArray(r.warnings) && p && p.font && r.warnings.some((w) => /not installed/.test(w))) {
          for (let i = 0; i < 25; i++) {
            await sleep(200);
            const f = await PC.exec('type.fonts', {}).catch(() => null);
            if (f && Array.isArray(f.families) && f.families.includes(p.font)) { await sleep(300); r.warnings = r.warnings.filter((w) => !/not installed/.test(w)); break; }
          }
        }
        if (!dropped.length) return r;
        const layer = r && typeof r === 'object' && Number.isInteger(r.layer) ? r.layer : null;
        if (dropped.includes('name') && params.name && /^(layer\.new|gradient\.fill|edit\.paste)/.test(id)) {
          try { await PC.exec('layer.renameLayer', { ...(layer === null ? {} : { layer }), name: String(params.name) }); dropped.splice(dropped.indexOf('name'), 1); } catch { /* останется имя по умолчанию */ }
        }
        const base = r && typeof r === 'object' && !Array.isArray(r) ? r : { result: r ?? true };
        return dropped.length ? { ...base, ignored_params: dropped } : base;
      } catch (e) {
        const bad = /unknown parameter `([^`]+)`/.exec(e.message || '');
        if (!bad || !p || !(bad[1] in p) || dropped.length > 5) throw e;
        dropped.push(bad[1]);
        delete p[bad[1]];
      }
    }
  }

  /** Экспорт и сохранение: то же окно «Экспортировать как», что и у человека, заполненное и подтверждённое. */
  async function saveFile(args) {
    const fmt = { jpeg: 'jpg', tif: 'tiff' }[String(args.format || 'png').toLowerCase()] || String(args.format || 'png').toLowerCase();
    if (!['psd', 'png', 'jpg', 'webp', 'gif', 'tiff'].includes(fmt)) throw new Error('Формат не поддерживается: ' + fmt + '. Есть psd, png, jpg, webp, gif, tiff.');
    const ui = await PC.call('ui.inspect');
    if (!ui.document) throw new Error('Документ не открыт');
    const name = (String(args.name || ui.document.name || 'Без названия').replace(/\.[a-z0-9]{2,5}$/i, '').replace(/[\\/:*?"<>|]/g, ' ').trim() || 'Без названия') + '.' + fmt;
    if (fmt === 'psd') {
      Files.nextName(name, args.where === 'computer');
      await PC.call('ui.menu.invoke', { id: 'file.saveAs' });
      return { ok: true, file: name, where: args.where === 'computer' ? 'скачан на компьютер' : '«Мои файлы»' };
    }
    const keep = window.STUDIO_SAVES;
    let got = null;
    window.STUDIO_SAVES = (path, bytes) => { if (bytes instanceof Uint8Array) { got = bytes.slice(); return true; } return false; };
    try {
      await PC.call('ui.menu.invoke', { id: 'file.export.exportAs' });
      let g = null;
      for (let i = 0; i < 20 && !g; i++) { await sleep(150); g = await topDialog().catch(() => null); }
      if (!g) throw new Error('Окно экспорта не открылось');
      try {
        await PC.call('ui.dialog.set', { dialog: g.id, field: 'format', value: fmt });
        if (fmt === 'jpg' || fmt === 'webp') {
          if (fmt === 'webp') await PC.call('ui.dialog.set', { dialog: g.id, field: 'lossless', value: false }).catch(() => {});
          await PC.call('ui.dialog.set', { dialog: g.id, field: 'quality', value: Math.max(1, Math.min(100, Math.round(Number(args.quality) || 90))) });
        }
        await PC.call('ui.dialog.confirm', { dialog: g.id });
      } catch (e) { await PC.call('ui.dialog.cancel', { dialog: g.id }).catch(() => {}); throw e; }
      for (let i = 0; i < 200 && !got; i++) await sleep(150);
    } finally { window.STUDIO_SAVES = keep; }
    if (!got) throw new Error('Редактор не отдал файл');
    if (args.where !== 'computer' && ['png', 'jpg', 'tiff'].includes(fmt)) {
      try { const saved = await Files.put(name, got); return { ok: true, file: saved, kb: Math.round(got.length / 1024), where: '«Мои файлы»' }; } catch { /* сервер не принял — отдаём на компьютер */ }
    }
    downloadBytes(name, got);
    return { ok: true, file: name, kb: Math.round(got.length / 1024), where: 'скачан на компьютер (папка «Загрузки»)' };
  }

  async function runTool(name, args) {
    if (mode !== 'act' && !READ_TOOLS.has(name)) {
      return { ok: false, error: 'Сейчас режим «Совет»: действия выключены. Объясни пользователю, как сделать это самому, или предложи переключиться в «Сделай».' };
    }
    switch (name) {
      case 'find_commands': {
        const d = card(name, args);
        const r = await findCommands(String(args.query || ''));
        cardResult(d, true);
        return r;
      }
      case 'get_state': {
        card(name, args);
        return await snapshot();
      }
      case 'look_at_screen': {
        const d = card(name, args);
        const img = await screenshot();
        cardResult(d, !!img, 'Снимок не получился');
        return img ? { ok: true, note: 'Снимок приложен следующим сообщением.', __image: img } : { ok: false, error: 'Снимок экрана не получился' };
      }
      case 'look_at_image': {
        const d = card(name, args);
        const img = await Smart.look().catch(() => null) || await screenshot();
        cardResult(d, !!img, 'Снимок не получился');
        return img ? { ok: true, note: 'Изображение приложено следующим сообщением. Места на нём — доли 0–1000 от ширины и высоты.', __image: img } : { ok: false, error: 'Изображение не получилось' };
      }
      case 'remove_object':
      case 'remove_background':
      case 'select_area': {
        const d = card(name, args);
        markActing();
        root.classList.add('acting');
        try {
          let r;
          if (name === 'remove_background') r = await Smart.cutout();
          else if (name === 'remove_object') {
            const any = Array.isArray(args.boxes) && args.boxes.length;
            r = await Smart.erase(any ? await Smart.toPixels(args.boxes) : null);
          } else {
            const [b] = await Smart.toPixels(args.box || args.boxes);
            r = await PC.exec('select.rect', { x: Math.round(b[0]), y: Math.round(b[1]), width: Math.round(b[2] - b[0]), height: Math.round(b[3] - b[1]), ellipse: args.shape === 'ellipse', feather: Math.max(0, Math.min(250, Number(args.feather) || 0)) });
            r = { ok: true, selected: r };
          }
          cardResult(d, true, '', true);
          return r;
        } catch (e) { cardResult(d, false, e.message); return { ok: false, error: e.message }; } finally { root.classList.remove('acting'); }
      }
      case 'run_command':
      case 'open_command': {
        const c = await commandById(String(args.id || ''));
        if (c.id === 'layer.removeBackground' && name === 'run_command') return runTool('remove_background', {});
        if ((c.id === 'edit.contentAwareFill' || (c.id === 'edit.fill' && args.params && args.params.contents === 'contentAware')) && name === 'run_command' && !smartOff) return runTool('remove_object', {});
        const label = [name === 'open_command' ? 'Открываю' : 'Выполняю', ruPath(c) + (args.params && typeof args.params.name === 'string' ? ` «${clip(args.params.name, 40)}»` : '')];
        if (CONFIRM.test(c.id) && !(await confirmAction(`Помощник хочет выполнить «${ruPath(c)}». Разрешить?`))) {
          card(name, args, ['Пропущено пользователем', ruPath(c)]).classList.add('fail');
          return { ok: false, error: 'Пользователь не разрешил это действие. Не повторяй его, спроси, как поступить.' };
        }
        const d = card(name, args, label);
        markActing();
        root.classList.add('acting');
        try {
          const r = name === 'open_command'
            ? await PC.call('ui.menu.invoke', { id: c.id })
            : await execLenient(c.id, args.params);
          cardResult(d, true, '', name === 'run_command');
          return short(compact(r));
        } catch (e) {
          cardResult(d, false, e.message);
          return { ok: false, error: e.message, params_doc: c.params ? clip(String(c.params), 500) : undefined };
        } finally {
          root.classList.remove('acting');
        }
      }
      case 'set_dialog_field': {
        const d = card(name, args);
        try {
          const g = await topDialog();
          const r = await PC.call('ui.dialog.set', { dialog: g.id, field: String(args.field), value: args.value });
          cardResult(d, true);
          return short(r);
        } catch (e) { cardResult(d, false, e.message); return { ok: false, error: e.message }; }
      }
      case 'confirm_dialog':
      case 'cancel_dialog': {
        const d = card(name, args);
        try {
          const g = await topDialog();
          if (name === 'confirm_dialog') markActing();
          const r = await PC.call(name === 'confirm_dialog' ? 'ui.dialog.confirm' : 'ui.dialog.cancel', { dialog: g.id });
          cardResult(d, true, '', name === 'confirm_dialog');
          return short(r);
        } catch (e) { cardResult(d, false, e.message); return { ok: false, error: e.message }; }
      }
      case 'select_tool': {
        const d = card(name, args);
        try { await PC.call('ui.set', { tool: String(args.tool) }); cardResult(d, true); return { ok: true }; } catch (e) { cardResult(d, false, e.message); return { ok: false, error: e.message }; }
      }
      case 'undo': {
        const n = Math.max(1, Math.min(20, parseInt(args.steps, 10) || 1));
        const d = card(name, { steps: n });
        try { for (let i = 0; i < n; i++) await PC.exec('edit.undo'); cardResult(d, true); return { ok: true }; } catch (e) { cardResult(d, false, e.message); return { ok: false, error: e.message }; }
      }
      case 'save_file': {
        const d = card(name, args, ['Сохраняю', String(args.format || 'png').toUpperCase()]);
        try { const r = await saveFile(args); cardResult(d, true); return r; } catch (e) { cardResult(d, false, e.message); return { ok: false, error: e.message }; }
      }
      case 'save_as_action': {
        const nm = String(args.name || '').trim() || 'Помощник ' + new Date().toLocaleTimeString().slice(0, 5);
        const range = args.scope === 'conversation' ? actRanges[0] : actRanges[actRanges.length - 1];
        if (!range) return { ok: false, error: 'Пока нечего сохранять: в этом разговоре документ ещё не менялся.' };
        const d = card(name, args, ['Сохраняю экшен', nm]);
        try {
          const r = await saveAction(nm, range.from);
          cardResult(d, true);
          return { ok: true, action: r.action, steps: r.steps, where: 'Окно › Экшены' };
        } catch (e) { cardResult(d, false, e.message); return { ok: false, error: e.message }; }
      }
      case 'apply_action_to_open_documents': {
        const nm = String(args.name || '').trim();
        const ui = await PC.call('ui.inspect');
        const count = ((ui.session && ui.session.documents) || []).length;
        if (!count) return { ok: false, error: 'Нет открытых документов' };
        if (!(await confirmAction(`Помощник хочет применить экшен «${nm}» ко всем открытым документам (${count}). Разрешить?`))) {
          return { ok: false, error: 'Пользователь не разрешил. Не повторяй, спроси, как поступить.' };
        }
        const d = card(name, args, ['Применяю экшен', `${nm} → документов: ${count}`]);
        markActing();
        const results = await applyActionToAll(nm);
        const bad = results.filter((x) => x.failed);
        cardResult(d, !bad.length, bad.map((x) => `${x.document}: ${x.failed}`).join('; '));
        return { ok: !bad.length, results };
      }
      default:
        return { ok: false, error: `Инструмента «${name}» нет. Доступны только: ${TOOL_NAMES.join(', ')}. Кликов по координатам нет: найди команду через find_commands и выполни её run_command или open_command.` };
    }
  }

  // Модель иногда пишет вызов инструмента текстом вместо tool_calls — подхватываем его.
  const TOOL_NAMES = ['find_commands', 'get_state', 'look_at_screen', 'look_at_image', 'remove_object', 'remove_background', 'select_area', 'run_command', 'open_command', 'set_dialog_field', 'confirm_dialog', 'cancel_dialog', 'select_tool', 'undo', 'save_file', 'save_as_action', 'apply_action_to_open_documents'];
  function inlineCalls(text) {
    if (!text || !/[{[]/.test(text)) return [];
    const m = text.match(/\{[\s\S]*\}/);
    if (!m) return [];
    try {
      const o = JSON.parse(m[0]);
      const list = Array.isArray(o) ? o : [o];
      return list
        .filter((x) => x && TOOL_NAMES.includes(x.name))
        .map((x) => ({ function: { name: x.name, arguments: x.arguments || x.parameters || {} } }));
    } catch { return []; }
  }

  // ------------------------------------------------------------------ разговор с моделью
  // Память разговора. У модели ограниченный контекст (CTX токенов, сервер сообщает его при запуске);
  // если история не влезает, сервер модели молча отрезает её начало — вместе с задачей, и помощник
  // начинает ходить по кругу. Поэтому прошлые просьбы уходят сжато (просьба и итог, без шагов и
  // снимков), текущая — целиком; если и она не влезает, сначала сокращаются старые результаты шагов,
  // потом выпадают самые ранние шаги, но сама просьба остаётся всегда.
  let CTX = 32768;
  let turnStart = 0;
  const AUTO_STATE = /\n\n\[Состояние [^\]]*— автоматически\][\s\S]*$/;
  const AUTO_MSG = /^\[(Снимок экрана|Состояние|Подсказка панели)[^\]]*автоматически\]/;
  const plainText = (t) => String(t || '').replace(/<tool_call>[\s\S]*?<\/tool_call>/g, '').replace(/<think>[\s\S]*?<\/think>/g, '')
    .replace(/<?function=[\w.-]+>[\s\S]*?(<\/function>|$)/g, '').replace(/<\/?tool_call>/g, '').trim();
  const sizeOf = (m) => String(m.content || '').length + (m.tool_calls ? JSON.stringify(m.tool_calls).length : 0) + (m.images ? m.images.length * 3500 : 0);
  function outgoing() {
    const start = Math.min(Math.max(0, turnStart), convo.length);
    const older = [];
    // Что сделано по прошлой просьбе, дописывается к следующему сообщению человека: свои слова модель повторяет
    // как образец, и вместо вызова инструмента начинала писать «[Сделано: …]».
    const journal = [];
    let carry = '';
    const closeJournal = () => { if (journal.length) carry = '[Журнал панели — автоматически. По прошлой просьбе выполнено: ' + clip(journal.join('; '), 900) + ']\n\n'; journal.length = 0; };
    for (const m of convo.slice(0, start)) {
      if (m.role === 'tool') continue;
      if (m.role === 'user') {
        if (AUTO_MSG.test(String(m.content || ''))) continue;
        closeJournal();
        older.push({ role: 'user', content: carry + clip(String(m.content || '').replace(AUTO_STATE, ''), 1500) });
        carry = '';
      } else if (m.role === 'assistant') {
        const text = plainText(m.content);
        const acts = (m.tool_calls || []).map(callBrief).filter(Boolean);
        if (acts.length) journal.push(...acts);
        const line = text ? clip(text, 1200) : '';
        if (!line) continue;
        const last = older[older.length - 1];
        if (last && last.role === 'assistant') last.content = squeeze(last.content + '\n' + line, 5000);
        else older.push({ role: 'assistant', content: line });
      }
    }
    closeJournal();
    const recent = older.slice(-16);
    while (recent.length && recent[0].role !== 'user') recent.shift();
    const now = convo.slice(start).map((m) => ({ ...m }));
    if (carry && now[0] && now[0].role === 'user') now[0].content = carry + now[0].content;
    const out = recent.concat(now);
    // Только последний снимок экрана: картинки тяжёлые.
    let images = 0;
    for (let i = out.length - 1; i >= 0; i--) {
      if (!out[i].images) continue;
      if (images >= 1) delete out[i].images; else images += out[i].images.length;
    }
    const budget = Math.max(12000, Math.round(CTX * 2.6) - 27500);
    let total = out.reduce((n, m) => n + sizeOf(m), 0);
    let task = out.length - (convo.length - start); // где в out начинается текущая просьба
    // 1) прошлые просьбы, начиная с самых старых
    while (total > budget && task > 0) {
      total -= sizeOf(out.shift());
      task--;
      while (task > 0 && out[0].role !== 'user') { total -= sizeOf(out.shift()); task--; }
    }
    // 2) старые результаты шагов и устаревшие состояния текущей просьбы
    for (let i = task + 1; total > budget && i < out.length - 6; i++) {
      const m = out[i];
      if ((m.role === 'tool' || AUTO_MSG.test(String(m.content || ''))) && String(m.content || '').length > 400) {
        total -= sizeOf(m);
        m.content = clip(String(m.content), 300);
        delete m.images;
        total += sizeOf(m);
      }
    }
    // 3) самые ранние шаги текущей просьбы (целыми группами: ответ модели и результаты его шагов)
    let dropped = 0;
    while (total > budget && out.length - (task + 1) > 8) {
      let end = task + 2;
      while (end < out.length - 8 && out[end].role !== 'assistant') end++;
      const removed = out.splice(task + 1, end - (task + 1));
      if (!removed.length) break;
      dropped += removed.length;
      total -= removed.reduce((n, m) => n + sizeOf(m), 0);
    }
    if (dropped) {
      out.splice(task + 1, 0, { role: 'user', content: `[Ранние шаги этой просьбы (${dropped} сообщ.) убраны, чтобы уместиться в память модели. Что уже сделано — смотри по последнему состоянию.]` });
      if (out[task + 2] && out[task + 2].role === 'tool') out.splice(task + 2, 0, { role: 'assistant', content: '[продолжаю]' });
    }
    return out;
  }

  // Запрос к серверу помощника. Если сервер не принимает запрос со снимком экрана (nginx по
  // умолчанию берёт не больше 1 МБ и при большем просто обрывает соединение — браузер пишет
  // «Failed to fetch»), запрос повторяется без снимка, и дальше снимки не отправляются.
  const BODY_LIMIT = 900 * 1024;
  let imagesBlocked = false;
  const withoutImages = (payload) => ({ ...payload, messages: payload.messages.map((m) => { const { images, ...rest } = m; void images; return rest; }) });
  const hasImages = (payload) => payload.messages.some((m) => m.images && m.images.length);
  function tellImagesBlocked() {
    if (imagesBlocked) return;
    imagesBlocked = true;
    msg('note', 'Сервер не принял запрос со снимком экрана, поэтому помощник отвечает без него. ' +
      'Чтобы он видел экран, добавьте в nginx для api/assistant.php строку <code>client_max_body_size 20m;</code> (готовый блок — в nginx.conf.example).');
  }
  async function explainNoAnswer(seconds) {
    try {
      const r = await fetch(CFG.api, { credentials: 'same-origin', cache: 'no-store' });
      if (r.ok) {
        const when = seconds >= 1 ? ` через ${Math.round(seconds)} с` : ' сразу';
        const why = seconds >= 45
          ? 'Похоже, сервер не дождался модели: для api/assistant.php нужна строка fastcgi_read_timeout 200s; (и такой же таймаут у прокси перед сервером, если он есть).'
          : 'Обычно так бывает, когда запрос больше, чем разрешает сервер (client_max_body_size 20m; для api/assistant.php), или его блокирует защита сервера.';
        return `Сервер оборвал соединение${when} и ничего не ответил, хотя сам помощник доступен. ${why} Готовый блок — в nginx.conf.example.`;
      }
      return `Сервер помощника ответил «${r.status}». Проверьте, что PHP обрабатывает файлы в папке api/.`;
    } catch {
      return 'Нет связи с сервером помощника: страница не может достучаться до api/assistant.php. Проверьте подключение и обновите страницу.';
    }
  }
  async function postApi(payload) {
    const post = (p) => fetch(CFG.api, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(p) });
    if (imagesBlocked && hasImages(payload)) payload = withoutImages(payload);
    if (hasImages(payload) && JSON.stringify(payload).length > BODY_LIMIT) payload = withoutImages(payload);
    let r;
    const t0 = performance.now();
    const took = () => (performance.now() - t0) / 1000;
    try {
      r = await post(payload);
    } catch (e) {
      console.warn('AI Фото: запрос к помощнику оборвался', e);
      if (!hasImages(payload)) throw new Error(await explainNoAnswer(took()));
      try { r = await post(withoutImages(payload)); } catch { throw new Error(await explainNoAnswer(took())); }
      tellImagesBlocked();
      return r;
    }
    if (r.status === 413 && hasImages(payload)) {
      r = await post(withoutImages(payload));
      tellImagesBlocked();
    }
    return r;
  }
  async function readAnswer(r) {
    let j;
    try { j = await r.json(); } catch {
      if (r.status === 413) throw new Error('Сервер не принял такой большой запрос (413). Нужна строка client_max_body_size 20m; в nginx — см. nginx.conf.example.');
      if (r.status === 502 || r.status === 504) throw new Error(`Сервер не дождался ответа модели (${r.status}). Нужна строка fastcgi_read_timeout 200s; в nginx — см. nginx.conf.example.`);
      throw new Error(`Сервер помощника ответил не JSON (HTTP ${r.status}). Проверьте, что PHP работает в папке api/.`);
    }
    return j;
  }
  // Шлюз модели не передаёт инструменты штатно (вызовы приходят текстом) — запоминаем это.
  // Только на время этой страницы: один случайный вызов текстом не должен навсегда менять способ общения.
  let textTools = false;
  async function ask() {
    const r = await postApi({ mode, messages: outgoing(), textTools });
    const j = await readAnswer(r);
    if (j && j.ok && j.textTools) textTools = true;
    if (!j.ok) {
      const e = new Error(j.error || 'Ошибка помощника');
      e.noVision = !!j.noVision;
      throw e;
    }
    return j;
  }

  async function send(fromBar) {
    if (busy) { stopRequested = true; return; }
    const field = typeof fromBar === 'string' ? null : input;
    const text = (typeof fromBar === 'string' ? fromBar : input.value).trim();
    if (!text) return;
    if (field) { field.value = ''; autosize(); }
    setBusy(true);
    stopRequested = false;
    allowAllThisTurn = false;
    autoAllowNoted = false;
    const resume = mode === 'act' && convo.length > turnStart && turnEnd !== '' && turnEnd !== 'done' && text.length < 90 && CONTINUE_RE.test(text);
    const unfinished = !resume && convo.length > 0 && turnEnd !== '' && turnEnd !== 'done';
    if (!resume) seen = new Map();
    msg('user', esc(text));
    turnFrom = await journalLength();
    turnRange = null;
    try {
      let state = null;
      let image = null;
      if (PC.ready()) {
        state = await snapshot().catch((e) => ({ error: e.message }));
        if (attachScreen) image = await screenshot();
      }
      if (!resume) turnStart = convo.length;
      convo.push({
        role: 'user',
        content: MODE_TAG[mode] + '\n' + text + (resume ? RESUME_NOTE : unfinished ? UNFINISHED_NOTE : '') + '\n\n[Состояние редактора — автоматически]\n' + clip(JSON.stringify(state ?? { note: 'Редактор ещё загружается' }), 4000),
        ...(image ? { images: [image] } : {}),
      });
      await runSteps();
    } catch (e) {
      turnFailed(e);
    } finally {
      turnDone();
    }
  }
  // Продолжить ту же просьбу после остановки по числу шагов (без нового сообщения).
  async function continueTurn() {
    if (busy) return;
    setBusy(true);
    stopRequested = false;
    try { await runSteps(); } catch (e) { turnFailed(e); } finally { turnDone(); }
  }
  function turnFailed(e) {
    typing(false);
    if (e.noVision) setEye(false);
    const [text, more] = String(e.message || e).split('\n\nПодробности: ');
    msg('err', esc(text) + (more ? `<details><summary>Подробности для разработчика</summary><div>${esc(more)}</div></details>` : ''));
  }
  function turnDone() {
    typing(false);
    setBusy(false);
    root.classList.remove('acting');
      if (turnRange) offerRemember(turnRange);
      turnRange = null;
    updateBarAnswer();
  }
  // Повторы считаются за всю просьбу, в том числе после «Продолжить».
  let seen = new Map();
  // Чем закончилась последняя просьба: '' — её не было, 'done' — модель закончила сама, 'limit' — кончились шаги,
  // 'stopped' — остановил человек, 'open' — оборвалась ошибкой. После всего, кроме 'done', «продолжи» — это
  // та же просьба: модель должна видеть свои прошлые шаги, иначе она начинает заново поверх сделанного.
  let turnEnd = '';
  const CONTINUE_RE = /^\s*(ну[ ,]+)?(да[ ,]+)?(продолж|дальше|далее|ещ[её]\b|доделай|доделывай|закончи|заверши|давай|continue|go on|keep going)/i;
  const RESUME_NOTE = '\n\n[Это продолжение той же просьбы: её начало и твои шаги — выше. Всё сделанное уже в документе (состояние ниже). '
    + 'Не начинай заново и не повторяй сделанное: сверь состояние с просьбой и выполни только то, что осталось.]';
  const UNFINISHED_NOTE = '\n\n[Прошлая просьба была прервана на полпути. Всё, что ты успел сделать, осталось в документе — оно в состоянии ниже. '
    + 'Если новая просьба с ней связана, продолжай с того, что есть; уже сделанное заново не создавай.]';
  const callBrief = (c) => {
    const f = (c && c.function) || {};
    if (!f.name || READ_TOOLS.has(f.name)) return '';
    let a = f.arguments;
    if (typeof a === 'string') { try { a = JSON.parse(a || '{}'); } catch { a = {}; } }
    const args = clip(JSON.stringify(a || {}), 170);
    return f.name === 'run_command' ? args : f.name + ' ' + args;
  };
  const squeeze = (t, max) => (t.length > max ? t.slice(0, Math.round(max * 0.25)) + '\n…[часть шагов опущена]…\n' + t.slice(-Math.round(max * 0.7)) : t);
  // Последние ответы модели как есть — прикладываются к сообщению об ошибке, чтобы было видно, что пошло не так.
  const agentTrace = [];
  const noteTrace = (j, calls) => {
    agentTrace.push({ t: new Date().toISOString().slice(11, 19), finish: j.finish || '', ...(j.broken ? { broken: true } : {}), ...(j.debug ? { debug: clip(String(j.debug), 600) } : {}), text: clip(String(j.rawText || (j.message || {}).content || ''), 700), calls: calls.map((c) => clip(((c.function || {}).name || '') + ' ' + JSON.stringify((c.function || {}).arguments || {}), 300)) });
    if (agentTrace.length > 12) agentTrace.shift();
  };
  // Модель иногда вместо действия пишет человеку «код» или только обещает сделать. Возвращает, что ей ответить.
  const ASKED_CODE = /код|скрипт|json|python|питон|макрос|script|html|css|svg|sql|vba|формул|lisp|лисп|выражени/i;
  const NUDGE = '[Подсказка панели — автоматически] ';
  const turnAsk = () => String((convo[turnStart] || {}).content || '').replace(AUTO_STATE, '');
  const looksCode = (t) => /```[\s\S]*?(```|$)/.test(t) || /^\s*[[{][\s\S]*"[\w.-]+"\s*:/m.test(t);
  function nudgeFor(j, content) {
    if (!content && j.finish !== 'length' && !j.broken) return NUDGE + 'Ответ пришёл пустым: ни вызова инструмента, ни текста. Выполни просьбу: вызови нужный инструмент; если всё уже сделано — напиши итог одной фразой.';
    if (j.finish === 'length') return NUDGE + 'Твой ответ не поместился и оборвался. Раздели работу на части: один короткий вызов инструмента за раз, без длинных списков и пояснений.';
    if (j.broken) return NUDGE + 'Вызов инструмента написан с ошибкой и не выполнен. Вызови его ещё раз штатно: одно имя инструмента и правильные параметры, без пояснений вокруг.';
    if (content && !/[а-яё]/i.test(content) && /[а-яё]/i.test(turnAsk())) return NUDGE + 'Пользователь этого не поймёт. Если собирался вызвать инструмент — вызови его штатно; если задача выполнена — напиши итог одной фразой по-русски.';
    if (mode === 'act' && looksCode(content) && !ASKED_CODE.test(turnAsk())) return NUDGE + 'Пользователь не просил код и не сможет им воспользоваться. Сделай это сам инструментами (run_command) или, если задача уже выполнена, заверши одной фразой без кода.';
    return '';
  }
  // «Сейчас добавлю лучи…» — и ни одного вызова: обещание без дела.
  const promised = (t) => mode === 'act' && !/\?\s*$/.test(t) && /(^|[.!\n]\s*)(сейчас|теперь|далее|затем|приступаю|начинаю|начн[уё]|продолжаю|продолжу|перехожу|добавляю|добавлю|создаю|создам|рисую|нарисую|делаю|сделаю|исправляю|исправлю|выполняю|выполню)(?![а-яё])[^.!?\n]*[.…:!]*\s*$/i.test(t);

  async function runSteps() {
    const limit = agentSteps();
    let nudges = 0;
    let promiseNudged = false;
    turnEnd = 'open';
    for (let step = 0; ; step++) {
      if (stopRequested) { turnEnd = 'stopped'; msg('bot', 'Остановлено.'); break; }
      if (step >= limit) {
        turnEnd = 'limit';
        const d = msg('note', `Сделал ${limit} шагов подряд и остановился (так задано: «Настройки» внизу панели). Нажмите кнопку или напишите «продолжи» — продолжу с этого места. `);
        const b = document.createElement('button');
        b.className = 'st-mini';
        b.textContent = 'Продолжить';
        b.onclick = () => { b.disabled = true; continueTurn(); };
        d.appendChild(b);
        break;
      }
      typing(true);
      const j = await ask();
      typing(false);
        const m = j.message || {};
        let calls = Array.isArray(m.tool_calls) ? m.tool_calls : [];
        let content = (m.content || '').replace(/<tool_call>[\s\S]*?<\/tool_call>/g, '').replace(/<think>[\s\S]*?<\/think>/g, '')
          .replace(/<?function=[\w.-]+>[\s\S]*?(<\/function>|$)/g, '').replace(/<\/?tool_call>/g, '').trim();
        if (!calls.length) {
          calls = inlineCalls(content);
          if (calls.length) content = content.replace(/\{[\s\S]*\}/, '').trim();
        }
        content = content.replace(/\[(?:Сделано|Смотрел|Журнал панели)[^\]\n]*(?:\]|$)/gm, '').trim();
        noteTrace(j, calls);
        if (calls.length) nudges = 0;
        else {
          const hint = nudgeFor(j, content);
          if (hint) {
            nudges += 1;
            // Непонятный ответ человеку не показываем: он не для него.
            if (nudges <= 3) {
              convo.push({ role: 'assistant', content: clip(m.content || '', 1200) });
              convo.push({ role: 'user', content: hint });
              continue;
            }
            const d = msg('note', 'Модель несколько раз ответила непонятными командами вместо действия, поэтому я остановился. Всё сделанное осталось в документе. ');
            const b = document.createElement('button');
            b.className = 'st-mini';
            b.textContent = 'Попробовать ещё раз';
            b.onclick = () => { b.disabled = true; continueTurn(); };
            d.appendChild(b);
            break;
          }
          if (content && !promiseNudged && promised(content)) {
            promiseNudged = true;
            msg('bot', format(content));
            convo.push({ role: 'assistant', content: m.content || '' });
            convo.push({ role: 'user', content: NUDGE + 'Ты написал, что сделаешь, но инструмент не вызвал. Вызови его сейчас. Если всё уже готово — заверши одной фразой.' });
            continue;
          }
        }
        // «Сделай», а модель всё равно ответила как в «Совете» — одна попытка её поправить.
        if (mode === 'act' && !calls.length && step === 0 && /режим\S*\s*«?Совет/i.test(content)) {
          convo.push({ role: 'assistant', content: m.content || '' });
          convo.push({ role: 'user', content: MODE_NOTE.act + ' Выполни просьбу сейчас.' });
          continue;
        }
        convo.push({ role: 'assistant', content: m.content || '', ...(calls.length ? { tool_calls: calls } : {}) });
        if (content) msg('bot', format(content));
        if (!calls.length) { turnEnd = 'done'; break; }
        let pendingImage = null;
        let acted = false;
        for (const c of calls) {
          if (stopRequested) break;
          const fname = c.function && c.function.name;
          let a = (c.function && c.function.arguments) || {};
          if (typeof a === 'string') { try { a = JSON.parse(a || '{}'); } catch { a = {}; } }
          if (a && Array.isArray(a.params) && !a.params.length) a.params = {};
          const sig = fname + ' ' + JSON.stringify(a || {});
          const times = (seen.get(sig) || 0) + 1;
          seen.set(sig, times);
          let result;
          try { result = await runTool(fname, a || {}); } catch (e) { result = { ok: false, error: e.message || String(e) }; }
          if (result && result.__image) { pendingImage = result.__image; delete result.__image; }
          const reading = READ_TOOLS.has(fname);
          if (!reading) acted = true;
          // Одно и то же действие по кругу — подсказываем модели остановиться и проверить результат.
          if (times >= (reading ? 4 : 3)) {
            const warning = `Ты уже ${times} раз(а) вызывал ${fname} с теми же параметрами. Не повторяй. `
              + (reading ? 'Всё нужное уже получено — действуй или заверши ответ.' : 'Проверь результат (get_state или look_at_screen) и переходи к следующей части задачи; если задача выполнена — заверши её коротким итогом.');
            result = (result && typeof result === 'object' && !Array.isArray(result)) ? { ...result, warning } : { result, warning };
          }
          convo.push({ role: 'tool', tool_name: fname, content: clip(JSON.stringify(result ?? { ok: true }), 6000) });
        }
        // После действий — свежее состояние документа (и снимок, если помощнику можно смотреть
        // на экран): модель видит, что уже сделано, и не рисует одно и то же заново.
        if (acted && !stopRequested && PC.ready()) {
          const st = await snapshot().catch(() => null);
          if (!pendingImage && attachScreen && store.get('agentLook', true)) pendingImage = await screenshot().catch(() => null);
          convo.push({
            role: 'user',
            content: '[Состояние после этих шагов — автоматически]\n' + clip(JSON.stringify(st ?? {}), 3500) + (pendingImage ? '\n(снимок экрана приложен)' : ''),
            ...(pendingImage ? { images: [pendingImage] } : {}),
          });
        } else if (pendingImage) {
          convo.push({ role: 'user', content: '[Снимок экрана после действий — прислан автоматически]', images: [pendingImage] });
        }
    }
  }

  // ------------------------------------------------------------------ быстрая строка
  // Ctrl+Shift+Пробел: поле внизу над холстом. Ответ всплывает над ним; вся история — в панели.
  const bar = $('bar');
  const barInput = $('barInput');
  const barAnswer = $('barAnswer');
  function setBar(open) {
    root.classList.toggle('bar-open', open);
    if (open) { setTimeout(() => barInput.focus(), 30); updateBarAnswer(); }
  }
  function updateBarAnswer() {
    if (!root.classList.contains('bar-open')) return;
    if (busy) { barAnswer.innerHTML = '<div class="st-typing"><i></i><i></i><i></i></div>'; barAnswer.hidden = false; return; }
    const last = [...log.querySelectorAll('.st-msg.bot, .st-msg.err')].pop();
    if (!last || !barSent) { barAnswer.hidden = true; return; }
    barAnswer.hidden = false;
    barAnswer.innerHTML = `<div class="st-bar-text ${last.classList.contains('err') ? 'err' : ''}">${last.innerHTML}</div><button class="st-link" data-a="panel">Открыть в панели</button>`;
    barAnswer.querySelector('[data-a="panel"]').onclick = () => { setBar(false); setOpen(true); };
  }
  let barSent = false;
  async function sendFromBar() {
    const text = barInput.value.trim();
    if (!text || busy) return;
    barInput.value = '';
    barSent = true;
    const done = send(text);
    updateBarAnswer();
    await done;
    updateBarAnswer();
  }
  window.addEventListener('keydown', (e) => {
    if (e.code === 'Space' && e.shiftKey && (e.ctrlKey || e.metaKey) && !e.altKey) {
      e.preventDefault();
      e.stopImmediatePropagation();
      setBar(!root.classList.contains('bar-open'));
    }
  }, true);

  // ------------------------------------------------------------------ подсказки к фото
  // Открыли фото — помощник смотрит на него и на цифры тонов (document.toneStats) и предлагает
  // 2–3 правки одной кнопкой. Только из этого списка: модель не выдумывает команды.
  const HINT_IDS = [
    'layer.newAdjustmentLayer.curves', 'layer.newAdjustmentLayer.levels', 'layer.newAdjustmentLayer.brightnessContrast',
    'layer.newAdjustmentLayer.exposure', 'layer.newAdjustmentLayer.vibrance', 'layer.newAdjustmentLayer.hueSaturation',
    'layer.newAdjustmentLayer.colorBalance', 'layer.newAdjustmentLayer.photoFilter', 'image.adjustments.shadowsHighlights',
    'image.autoTone', 'image.autoContrast', 'image.autoColor', 'filter.sharpen.smartSharpen', 'filter.noise.reduceNoise',
  ];
  const hinted = new Set();
  let hinting = false;
  function setBadge(on) { root.classList.toggle('has-hints', on); }
  // Цифры тонов по сетке точек сведённого изображения (отдельной команды для них у редактора нет).
  async function toneStats(doc) {
    const nx = 24, ny = 16, asks = [];
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) asks.push(PC.exec('document.pixel', { x: Math.floor((i + 0.5) * doc.width / nx), y: Math.floor((j + 0.5) * doc.height / ny) }).catch(() => null));
    const px = (await Promise.all(asks)).map((r) => (Array.isArray(r) ? r : r && (r.rgba || r.rgb || r.color || r.pixel))).filter((c) => Array.isArray(c) && c.length >= 3 && (c[3] === undefined || c[3] > 0));
    if (px.length < 40) return null;
    const scale = px.some((c) => c[0] > 1 || c[1] > 1 || c[2] > 1) ? 1 : 255;
    const rgb = px.map((c) => c.slice(0, 3).map((v) => v * scale));
    const lum = rgb.map(([r, g, b]) => 0.2126 * r + 0.7152 * g + 0.0722 * b).sort((a, b) => a - b);
    const at = (q) => Math.round(lum[Math.min(lum.length - 1, Math.floor(q * lum.length))]);
    const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;
    const m = mean(lum), pct = (f) => Math.round(1000 * lum.filter(f).length / lum.length) / 10;
    return {
      luminance: { mean: Math.round(m), std: Math.round(Math.sqrt(mean(lum.map((v) => (v - m) ** 2)))), p1: at(0.01), p5: at(0.05), p50: at(0.5), p95: at(0.95), p99: at(0.99) },
      clippedShadowsPct: pct((v) => v < 4), clippedHighlightsPct: pct((v) => v > 251),
      rgbMean: [0, 1, 2].map((k) => Math.round(mean(rgb.map((c) => c[k])))),
      saturationMean: Math.round(100 * mean(rgb.map((c) => { const hi = Math.max(...c), lo = Math.min(...c); return hi ? (hi - lo) / hi : 0; }))) / 100,
      samples: px.length,
    };
  }
  // Документ сохранили под новым именем: это тот же снимок, второй раз не подсказываем.
  const hintedNames = new Set();
  const hintedAs = (name) => hintedNames.add(name);
  async function suggestHints(manual) {
    if (hinting || !PC.ready()) return;
    let ui;
    try { ui = await PC.call('ui.inspect'); } catch { return; }
    const sess = ui.session;
    const doc = sess && sess.active !== null && sess.active !== undefined ? sess.documents[sess.active] : null;
    if (!doc) { if (manual) toast('Сначала откройте фото'); return; }
    const key = `${doc.name}|${doc.width}x${doc.height}|${doc.path || ''}`;
    if (!manual && (hinted.has(key) || hintedNames.has(doc.name))) return;
    if (!manual) {
      const l = await PC.exec('layer.list', { flat: true }).catch(() => null);
      if (l && Array.isArray(l.layers) && l.layers.length > 1) return; // макет со слоями, а не снимок
    }
    hinted.add(key);
    const stats = await toneStats(doc).catch(() => null);
    if (!stats || !stats.luminance) { if (manual) toast('Не удалось измерить изображение'); return; }
    if (!manual && stats.luminance.std < 3) return; // пустой холст — советовать нечего
    hinting = true;
    const box = document.createElement('div');
    box.className = 'st-hints';
    box.innerHTML = `<div class="st-hints-head">${ICON.spark}<b>Подсказки к «${esc(doc.name)}»</b></div><div class="st-typing"><i></i><i></i><i></i></div>`;
    add(box);
    try {
      const all = await commands();
      await labelsLoaded;
      const pick = all.filter((c) => HINT_IDS.includes(c.id) && c.enabled);
      const shot = await screenshot();
      const content = `Изображение: ${doc.name}, ${doc.width}×${doc.height}\n[document.toneStats]\n${JSON.stringify(stats)}\n[Команды на выбор]\n` +
        JSON.stringify(pick.map((c) => ({ id: c.id, name: ruName(c), params: clip(String(c.params || ''), 700) })));
      const r = await postApi({ mode: 'suggest', messages: [{ role: 'user', content, ...(shot && attachScreen ? { images: [shot] } : {}) }] });
      const j = await readAnswer(r);
      if (!j.ok) throw new Error(j.error || 'помощник не ответил');
      let list = [];
      try {
        const raw = String(j.message.content || '').replace(/^```(?:json)?|```$/g, '').trim();
        list = (JSON.parse(raw).suggestions || []);
      } catch { list = []; }
      const allowed = new Set(pick.map((c) => c.id));
      list = list.filter((x) => x && allowed.has(x.command) && x.title).slice(0, 3);
      renderHints(box, doc, list, manual);
    } catch (e) {
      if (!manual) { console.warn('AI Фото: подсказки', e); box.remove(); return; }
      box.innerHTML = `<div class="st-hints-head">${ICON.spark}<b>Подсказки к фото</b></div><small class="st-hints-err">${esc(e.message || String(e))}</small>`;
    } finally {
      hinting = false;
    }
  }
  function renderHints(box, doc, list, manual) {
    if (!list.length && !manual) { box.remove(); return; } // нечего подсказать — не занимаем разговор
    if (!list.length) {
      box.innerHTML = `<div class="st-hints-head">${ICON.spark}<b>«${esc(doc.name)}» уже хорошо выглядит</b></div><small>Явных проблем с тонами и цветом не вижу. Спросите, если хотите что-то конкретное.</small>`;
      return;
    }
    box.innerHTML = `<div class="st-hints-head">${ICON.spark}<b>Подсказки к «${esc(doc.name)}»</b></div><div class="st-hints-list"></div>`;
    const wrap = box.querySelector('.st-hints-list');
    for (const h of list) {
      const b = document.createElement('button');
      b.className = 'st-chip st-hint';
      b.innerHTML = `<b>${esc(h.title)}</b>${h.why ? `<small>${esc(h.why)}</small>` : ''}`;
      b.onclick = async () => {
        if (b.disabled) return;
        b.disabled = true;
        const from = await journalLength();
        try {
          await PC.exec(h.command, h.params && typeof h.params === 'object' ? h.params : null);
          b.classList.add('done');
          b.querySelector('b').textContent = '✓ ' + h.title;
          // Первая применённая подсказка открывает «Запомнить как действие»: в экшен войдут
          // и она, и всё, что сделано после неё.
          if (from !== null && !box.dataset.offered) {
            box.dataset.offered = '1';
            const range = { from };
            actRanges.push(range);
            offerRemember(range);
          }
        } catch (e) {
          b.disabled = false;
          toast('Не получилось: ' + e.message, true);
        }
      };
      wrap.appendChild(b);
    }
    if (!root.classList.contains('open')) {
      setBadge(true);
      toast('Есть подсказки к фото — откройте помощника');
    }
  }
  async function watchDocuments() {
    for (;;) {
      await sleep(2500);
      if (!document.hidden && !busy && PC.ready()) {
        try {
          const s = (await PC.call('ui.inspect')).session;
          const cur = s && s.active != null ? s.documents[s.active] : null;
          document.title = cur && cur.name ? `${cur.name}${cur.dirty ? ' •' : ''} — AI Фото` : 'AI Фото';
        } catch { /* редактор занят */ }
      }
      if (CFG.suggestOnOpen === false || document.hidden || busy || hinting || !PC.ready()) continue;
      try {
        const ui = await PC.call('ui.inspect');
        const sess = ui.session;
        const doc = sess && sess.active !== null && sess.active !== undefined ? sess.documents[sess.active] : null;
        // Только открытые файлы: у нового пустого документа нет пути.
        if (doc && (doc.path || /\.(jpe?g|png|webp|tiff?|psd|heic|avif|gif|bmp)$/i.test(doc.name || ''))) suggestHints(false);
      } catch { /* редактор занят */ }
    }
  }

  // ------------------------------------------------------------------ буфер обмена и перетаскивание
  // Браузер отдаёт картинку из буфера обмена только странице (в событии paste), поэтому
  // Ctrl+V перехватывается здесь: картинка уходит в редактор (setClipboardImage), а затем
  // выполняется его «Вставить» — новый слой, а без документа — новый документ, как в Photoshop.
  const native = () => window.__photocraftNative;
  const fromPanel = (e) => root.contains(e.target);
  const pageClipboard = () => { const n = native(); return !!(n && typeof n.setClipboardImage === 'function'); };
  // Поле ввода внутри редактора: пока оно активно, eframe держит фокус на своём скрытом input.
  const editingText = () => { const a = document.activeElement; return !!a && !root.contains(a) && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA'); };
  let pasteCommand = null;   // какую вставку просили с клавиатуры
  let pasteTimer = 0;
  let holdV = false;         // V нажата вместе с Ctrl и отдана странице, а не редактору
  let clipMirrored = false;  // последняя копия из редактора дошла до системного буфера

  function toast(text, error) {
    let t = root.querySelector('.st-toast');
    if (!t) { t = document.createElement('div'); t.className = 'st-toast'; root.appendChild(t); }
    t.textContent = text;
    t.classList.toggle('err', !!error);
    t.classList.add('show');
    clearTimeout(t._timer);
    t._timer = setTimeout(() => t.classList.remove('show'), 3200);
  }
  async function runPaste(id) {
    try {
      const r = await PC.exec(id);
      if (r && r.pasted === false) toast('В буфере обмена нет картинки');
    } catch (e) {
      // Документа ещё нет: картинка из буфера сама становится документом по своему размеру.
      if (id !== 'file.newFromClipboard' && /no active document|no_document|нет открытого документа/i.test(String(e && (e.code || '') + ' ' + (e.message || e)))) return runPaste('file.newFromClipboard');
      if (/clipboard/i.test(String(e && e.message))) { toast('В буфере обмена нет картинки. Скопируйте её и нажмите Ctrl+V ещё раз.'); return; }
      toast('Не удалось вставить: ' + (e.message || e), true);
    }
  }
  async function decodeImage(file) {
    const bmp = await createImageBitmap(file);
    if (bmp.width * bmp.height > 16384 * 16384) throw new Error('картинка слишком большая');
    const c = document.createElement('canvas');
    c.width = bmp.width; c.height = bmp.height;
    const g = c.getContext('2d', { willReadFrequently: true });
    g.drawImage(bmp, 0, 0);
    bmp.close?.();
    const data = g.getImageData(0, 0, c.width, c.height).data;
    return { w: c.width, h: c.height, rgba: new Uint8Array(data.buffer, data.byteOffset, data.byteLength) };
  }

  window.addEventListener('keydown', (e) => {
    if (!pageClipboard() || fromPanel(e) || !PC.ready() || e.altKey || !(e.ctrlKey || e.metaKey) || e.code !== 'KeyV') return;
    if (editingText()) return; // в текстовом поле редактора Ctrl+V вставляет текст
    pasteCommand = e.shiftKey ? 'edit.pasteSpecial.pasteInPlace' : 'edit.paste';
    // Редактор не должен вставлять сам: содержимое буфера придёт следом, в событии paste.
    // Отпускание V он тоже считает вставкой — не отдаём и его, иначе слой вставится дважды.
    e.stopImmediatePropagation();
    holdV = true;
    clearTimeout(pasteTimer);
    // Если браузер так и не пришлёт paste — вставляем то, что скопировано внутри редактора.
    pasteTimer = setTimeout(() => { if (pasteCommand) { const id = pasteCommand; pasteCommand = null; runPaste(id); } }, 600);
  }, true);

  window.addEventListener('keyup', (e) => {
    if (!holdV || e.code !== 'KeyV') return;
    holdV = false;
    e.stopImmediatePropagation();
  }, true);

  // Картинка из буфера — в редактор: новым слоем, а без документа — новым документом.
  async function pasteFile(file, id) {
    try {
      const { w, h, rgba } = await decodeImage(file);
      if (!native().setClipboardImage(w, h, rgba)) throw new Error('картинка не подходит');
      await runPaste(Start.shown() ? 'file.newFromClipboard' : id || 'edit.paste');
      backToEditor();
    } catch (err) { toast('Не удалось вставить картинку: ' + (err.message || err), true); }
  }
  // Кнопка «Вставить»: буфер читает сам браузер (нужен HTTPS, в первый раз он спросит разрешение).
  async function pasteButton() {
    if (!navigator.clipboard || !navigator.clipboard.read) { toast('Нажмите Ctrl+V — картинка из буфера откроется здесь.'); return; }
    let blob = null;
    try {
      for (const it of await navigator.clipboard.read()) {
        const type = it.types.find((t) => t.startsWith('image/'));
        if (type) { blob = await it.getType(type); break; }
      }
    } catch { toast('Браузер не дал прочитать буфер. Нажмите Ctrl+V — так сработает без разрешения.'); return; }
    if (blob) pasteFile(blob); else toast('В буфере обмена нет картинки. Сделайте снимок экрана или скопируйте картинку.');
  }

  window.addEventListener('paste', (e) => {
    if (!pageClipboard() || !PC.ready()) return;
    if (fromPanel(e)) {
      // Снимок экрана вставляют, не глядя, где стоит курсор: из поля помощника он тоже идёт в редактор.
      if (e.target.closest && e.target.closest('.st-fb, .st-ask, .st-files')) return;
      const cd = e.clipboardData;
      const pic = [...((cd && cd.items) || [])].find((i) => i.kind === 'file' && i.type.startsWith('image/'));
      const typing = /^(INPUT|TEXTAREA)$/.test(e.target.tagName) && cd && [...cd.types].includes('text/plain');
      const file = pic && !typing && pic.getAsFile();
      if (!file) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      pasteFile(file);
      return;
    }
    const id = pasteCommand || 'edit.paste';
    pasteCommand = null;
    clearTimeout(pasteTimer);
    const items = [...((e.clipboardData && e.clipboardData.items) || [])];
    const item = items.find((i) => i.kind === 'file' && i.type.startsWith('image/'));
    if (!item) {
      if (editingText()) return; // текст — в поле ввода редактора
      // Скопировали что-то другое после картинки из редактора: та картинка уже не в буфере.
      if (clipMirrored) { native().clearClipboardImage(); clipMirrored = false; }
      const hasText = !!e.clipboardData && [...e.clipboardData.types].includes('text/plain');
      if (!hasText) {
        e.preventDefault();
        e.stopImmediatePropagation();
        runPaste(id);
        return;
      }
      // Текст получает редактор (инструмент «Текст» вставит его в надпись); если надпись не
      // редактируется — вставляем то, что скопировано внутри редактора.
      PC.call('ui.inspect').then((ui) => { if (!ui.textEdit) runPaste(id); }).catch(() => {});
      return;
    }
    e.preventDefault();
    e.stopImmediatePropagation();
    const file = item.getAsFile();
    if (!file) return;
    pasteFile(file, id);
  }, true);

  // Копирование из редактора (Ctrl+C, Скопировать совмещённые) — в системный буфер обмена,
  // чтобы вставить в другие программы. Нужен HTTPS; без него копия остаётся внутри редактора.
  window.__studioClipboardWrite = (w, h, rgba) => {
    if (takePixels) { const t = takePixels; takePixels = null; t({ w, h, rgba }); return; }
    clipMirrored = false;
    if (!window.isSecureContext || !navigator.clipboard || !window.ClipboardItem) return;
    try {
      const c = document.createElement('canvas');
      c.width = w; c.height = h;
      c.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(rgba.buffer, rgba.byteOffset, rgba.byteLength), w, h), 0, 0);
      const png = new Promise((resolve, reject) => c.toBlob((b) => (b ? resolve(b) : reject(new Error('png'))), 'image/png'));
      navigator.clipboard.write([new window.ClipboardItem({ 'image/png': png })]).then(() => { clipMirrored = true; }, () => {});
    } catch { /* копия остаётся внутри редактора */ }
  };

  // Перетаскивание файлов. На холст их принимает сам редактор (на документ — новым слоем,
  // мимо — открывает). Брошенные на панель помощника или край страницы файлы браузер открыл
  // бы вместо редактора — передаём их редактору: они открываются как новые документы.
  const isFileDrag = (e) => !!e.dataTransfer && [...e.dataTransfer.types].includes('Files');
  let dropHideTimer = 0;
  function showDrop(on) {
    root.classList.toggle('dropping', on);
    clearTimeout(dropHideTimer);
    if (on) dropHideTimer = setTimeout(() => root.classList.remove('dropping'), 400);
  }
  window.addEventListener('dragover', (e) => {
    if (!isFileDrag(e)) return;
    e.preventDefault();
    showDrop(true);
  });
  window.addEventListener('drop', (e) => {
    showDrop(false);
    if (!isFileDrag(e)) return;
    const canvas = document.getElementById('photocraft_canvas');
    if (!canvas || e.target === canvas) return;
    e.preventDefault();
    const files = [...e.dataTransfer.files];
    if (!files.length) return;
    const dt = new DataTransfer();
    files.forEach((f) => dt.items.add(f));
    // Точка у нижнего края холста — строка состояния, не документ: файлы откроются отдельно.
    const r = canvas.getBoundingClientRect();
    const opts = { bubbles: true, cancelable: true, dataTransfer: dt, clientX: r.left + r.width / 2, clientY: r.bottom - 4 };
    for (const type of ['dragenter', 'dragover', 'drop']) canvas.dispatchEvent(new DragEvent(type, opts));
    toast(files.length === 1 ? 'Открываю ' + files[0].name : 'Открываю файлы: ' + files.length);
  });

  // Мост для «Моих файлов» (apps/photocraft-web/src/control_bridge.rs): open, takesSaves, savedToServer.
  const VC_SAVES = () => window.__photocraftNative;
  function openInEditor(name, bytes) {
    const n = window.__photocraftNative;
    return !!(n && typeof n.open === 'function' && n.open(name, bytes));
  }
  // Редактор считает документ сохранённым, только когда сервер его принял.
  function confirmSaved(d) {
    const n = window.__photocraftNative;
    if (n && typeof n.savedToServer === 'function' && Number(d.token) > 0) n.savedToServer(Number(d.token));
  }
  function notSaved() { toast('Не сохранено: изменения остались в редакторе, документ помечен как несохранённый.'); }
  const saveCommand = (saveAs) => PC.call('ui.menu.invoke', { command: saveAs ? 'file.saveAs' : 'file.save' });
  const newDocument = () => PC.call('ui.menu.invoke', { command: 'file.new' });

  // ------------------------------------------------------------------ убрать объект, убрать фон
  // Нейросети работают в браузере (studio/web/smart-worker.js, файлы — в папке ai/1): снимок никуда не уходит.
  // Точки снимка отдаёт сам редактор через «Скопировать совмещённые», готовое возвращается вставкой.
  let takePixels = null;
  const Smart = (() => {
    let worker = null;
    let seq = 0;
    let onProgress = null;
    let running = false;
    const waits = new Map();
    function start() {
      if (worker) return worker;
      const w = new Worker(new URL('studio/smart-worker.js', document.baseURI), { type: 'module' });
      const fail = (text) => { for (const [, x] of waits) x.reject(new Error(text)); waits.clear(); worker = null; w.terminate(); };
      w.onmessage = (e) => {
        const m = e.data;
        if (m.progress) { if (onProgress) onProgress(m.progress); return; }
        const x = waits.get(m.id);
        waits.delete(m.id);
        if (x) { if (m.error) x.reject(new Error(m.error)); else x.resolve(m.result); }
      };
      w.onerror = (e) => fail('браузер не запустил обработку' + (e && e.message ? ': ' + e.message : ''));
      w.postMessage({ op: 'init', args: { base: fromRoot('ai/1/') } });
      worker = w;
      return w;
    }
    const run = (op, args, give) => new Promise((resolve, reject) => { const id = ++seq; const w = start(); waits.set(id, { resolve, reject }); w.postMessage({ id, op, args }, give || []); });
    async function grab(command) {
      const got = new Promise((resolve) => { takePixels = resolve; });
      try {
        await PC.exec(command, {});
        const r = await Promise.race([got, sleep(20000).then(() => null)]);
        if (!r) throw new Error('редактор не отдал изображение');
        return r;
      } finally { takePixels = null; const n = native(); if (n && n.clearClipboardImage) n.clearClipboardImage(); }
    }
    async function info() {
      const d = (await PC.call('ui.inspect')).document;
      if (!d) throw new Error('Сначала откройте изображение');
      return d;
    }
    function work(text) {
      let b = root.querySelector('.st-work');
      if (!b) { b = document.createElement('div'); b.className = 'st-work'; b.setAttribute('role', 'status'); root.appendChild(b); }
      b.innerHTML = '<i></i><span></span>';
      b.lastChild.textContent = text || '';
      b.classList.toggle('show', !!text);
    }
    async function guarded(first, f) {
      if (running) throw new Error('Предыдущая обработка ещё идёт');
      running = true;
      onProgress = work;
      work(first);
      try { return await f(); } finally { running = false; onProgress = null; work(''); }
    }
    // Весь снимок таким, каким его видно (все слои вместе).
    async function picture() {
      const d = await info();
      if (d.hasSelection) { await PC.exec('select.deselect', {}); }
      const px = await grab('edit.copyMerged');
      if (px.w !== d.width || px.h !== d.height) throw new Error('редактор отдал не весь снимок');
      return { ...px, d };
    }
    /** boxes — [[x0, y0, x1, y1]] в точках снимка; без них убирается то, что выделено. */
    const erase = (boxes, painted) => guarded('Готовлю снимок…', async () => {
      const d = await info();
      let mask = painted ? painted(d) : null;
      if (!mask && (!boxes || !boxes.length)) {
        if (!d.hasSelection || !d.selectionBounds) throw new Error('Сначала выделите то, что нужно убрать');
        const [x, y] = d.selectionBounds;
        const part = await grab('edit.copyMerged');
        const a = new Uint8Array(part.w * part.h);
        for (let i = 0; i < a.length; i++) a[i] = part.rgba[i * 4 + 3];
        mask = { x, y, w: part.w, h: part.h, a };
      }
      const px = await picture();
      const r = await run('erase', { w: px.w, h: px.h, rgba: px.rgba, boxes, mask }, [px.rgba.buffer]);
      if (!native().setClipboardImage(r.w, r.h, new Uint8Array(r.rgba.buffer))) throw new Error('редактор не принял результат');
      const layers = (px.d.layers || []).length;
      if (layers > 1) await PC.exec('layer.selectTop', {}).catch(() => {});
      await PC.exec('edit.paste', { center: [r.x + r.w / 2, r.y + r.h / 2] });
      native().clearClipboardImage();
      return { ok: true, note: 'Объект убран, фон дорисован отдельным слоем сверху.' };
    });
    // Инструмент «Удаление»: мазки кистью (обвели объект по кругу — убирается всё внутри).
    const strokes = (p) => erase(null, (d) => {
      const list = (Array.isArray(p.strokes) ? p.strokes : [p.points]).map((q) => (Array.isArray(q) ? { points: q } : q)).filter((q) => q && Array.isArray(q.points) && q.points.length);
      if (!list.length) throw new Error('Закрасьте кистью то, что нужно убрать');
      const c = document.createElement('canvas');
      c.width = d.width; c.height = d.height;
      const g = c.getContext('2d', { willReadFrequently: true });
      g.lineCap = g.lineJoin = 'round';
      let box = [d.width, d.height, 0, 0];
      for (const q of list) {
        const size = Math.max(2, Number(q.size || p.size) || 30) * 1.15;
        const pts = q.points.map((v) => [Number(v[0]) || 0, Number(v[1]) || 0]);
        g.globalCompositeOperation = q.subtract ? 'destination-out' : 'source-over';
        g.lineWidth = size;
        g.beginPath();
        pts.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
        if (pts.length === 1) g.lineTo(pts[0][0] + 0.01, pts[0][1]);
        g.stroke();
        const [a, z] = [pts[0], pts[pts.length - 1]];
        if (p.closeLoops !== false && pts.length > 5 && Math.hypot(a[0] - z[0], a[1] - z[1]) <= size * 1.5) g.fill();
        if (!q.subtract) for (const [x, y] of pts) box = [Math.min(box[0], x - size), Math.min(box[1], y - size), Math.max(box[2], x + size), Math.max(box[3], y + size)];
      }
      const x = Math.max(0, Math.floor(box[0])), y = Math.max(0, Math.floor(box[1]));
      const w = Math.min(d.width, Math.ceil(box[2])) - x, h = Math.min(d.height, Math.ceil(box[3])) - y;
      if (w < 1 || h < 1) throw new Error('Мазок вне изображения');
      const px = g.getImageData(x, y, w, h).data;
      const a = new Uint8Array(w * h);
      for (let i = 0; i < a.length; i++) a[i] = px[i * 4 + 3];
      return { x, y, w, h, a };
    });
    const cutout = (command) => guarded('Готовлю снимок…', async () => {
      const d = await info();
      const w = d.width, h = d.height;
      const layers = d.layers || [];
      const active = layers.find((l) => l.id === d.activeLayer) || layers[0];
      // Несколько слоёв: большой слой — работаем с ним одним; заплатки поверх снимка — со всеми сразу, в группе.
      const box = active && active.bounds;
      const alone = layers.length > 1 && box && (command || box[2] * box[3] >= 0.4 * w * h);
      const together = layers.length > 1 && !alone;
      if (d.hasSelection) await PC.exec('select.deselect', {});
      const px = await grab(alone ? 'edit.copy' : 'edit.copyMerged');
      const r = await run('cutout', { w: px.w, h: px.h, rgba: px.rgba }, [px.rgba.buffer]);
      if (!r.found) throw new Error('На снимке не нашлось отдельного объекта: непонятно, что оставить');
      if (px.w !== w || px.h !== h) {
        const [x0, y0] = alone && box[2] === px.w && box[3] === px.h ? box : [0, 0];
        const full = new Uint8Array(w * h);
        for (let y = Math.max(0, -y0); y < px.h && y + y0 < h; y++) for (let x = Math.max(0, -x0); x < px.w && x + x0 < w; x++) full[(y + y0) * w + x + x0] = r.mask[y * px.w + x];
        r.mask = full;
      }
      const n = native();
      if (together) { await PC.exec('layer.new.layerFromBackground', { ifPresent: true }).catch(() => {}); await PC.exec('select.allLayers', {}); await PC.exec('layer.groupLayers', {}); }
      if (!together && typeof n.setSubjectMask === 'function') {
        if (!n.setSubjectMask(w, h, r.mask)) throw new Error('редактор не принял результат');
        try { await PC.exec(command || 'layer.removeBackground', {}); } finally { n.clearSubjectMask(); }
        return { ok: true, note: 'Фон скрыт маской слоя: его можно вернуть кистью по маске.' };
      }
      const gray = new Uint8Array(w * h * 4);
      for (let i = 0; i < r.mask.length; i++) { gray[i * 4] = gray[i * 4 + 1] = gray[i * 4 + 2] = r.mask[i]; gray[i * 4 + 3] = 255; }
      if (!together) await PC.exec('layer.new.layerFromBackground', { ifPresent: true });
      await PC.exec('layer.layerMask.revealAll', {}).catch(() => {});
      if (!n.setClipboardImage(w, h, gray)) throw new Error('редактор не принял результат');
      await PC.exec('edit.pasteSpecial.pasteInPlace', { target: 'mask' });
      n.clearClipboardImage();
      return { ok: true, note: 'Фон скрыт маской слоя.' };
    });
    // Снимок для модели: только изображение, без окон редактора — по нему она называет места объектов.
    async function look() {
      const d = await info();
      if (d.hasSelection) return null;
      const px = await grab('edit.copyMerged');
      const c = document.createElement('canvas');
      c.width = px.w; c.height = px.h;
      c.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(px.rgba.buffer, px.rgba.byteOffset, px.rgba.byteLength), px.w, px.h), 0, 0);
      const k = Math.min(1, CFG.screenshotMax / Math.max(px.w, px.h));
      const o = document.createElement('canvas');
      o.width = Math.max(1, Math.round(px.w * k)); o.height = Math.max(1, Math.round(px.h * k));
      const g = o.getContext('2d');
      g.fillStyle = '#fff'; g.fillRect(0, 0, o.width, o.height);
      g.imageSmoothingQuality = 'high';
      g.drawImage(c, 0, 0, o.width, o.height);
      return o.toDataURL('image/jpeg', 0.8).split(',')[1];
    }
    // Доли 0…1000 от ширины и высоты снимка → точки.
    async function toPixels(boxes) {
      const d = await info();
      const list = (Array.isArray(boxes) && typeof boxes[0] === 'number' ? [boxes] : Array.isArray(boxes) ? boxes : [])
        .map((b) => (Array.isArray(b) ? b : b && Array.isArray(b.box) ? b.box : b && Array.isArray(b.bbox_2d) ? b.bbox_2d : null))
        .filter((b) => b && b.length === 4 && b.every((v) => Number.isFinite(+v)))
        .map((b) => b.map(Number))
        .map(([x0, y0, x1, y1]) => [Math.min(x0, x1), Math.min(y0, y1), Math.max(x0, x1), Math.max(y0, y1)].map((v, i) => Math.max(0, Math.min(1000, v)) / 1000 * (i % 2 ? d.height : d.width)))
        .filter((b) => b[2] - b[0] >= 2 && b[3] - b[1] >= 2);
      if (!list.length) throw new Error('Нужны места объектов: boxes [[x0, y0, x1, y1], …] в долях 0–1000 от снимка');
      return list.slice(0, 12);
    }
    return { erase, strokes, cutout, look, toPixels, busy: () => running };
  })();
  // Кнопка «Удалить фон», команда «Объект» и инструмент «Удаление» в самом редакторе: их тоже делает нейросеть.
  // Не вышло загрузить её — дальше эти команды выполняет сам редактор, по-старому.
  let smartOff = typeof OffscreenCanvas === 'undefined' || typeof Worker === 'undefined';
  window.STUDIO_COMMAND = (id, params) => {
    if (smartOff || Smart.busy()) return false;
    let p = {};
    try { p = JSON.parse(params || '{}') || {}; } catch { /* без параметров */ }
    if (id === 'paint.remove' && p.target && p.target !== 'pixels') return false;
    if (id === 'select.subject' && p.mode && p.mode !== 'replace') return false;
    (id === 'paint.remove' ? Smart.strokes(p) : Smart.cutout(id)).catch((e) => {
      const text = e.message || String(e);
      if (/не загрузил|не запустил|import|wasm|fetch/i.test(text)) { smartOff = true; PC.exec(id, p).catch((x) => toast(x.message, true)); return; }
      toast(text, true);
    });
    return true;
  };

  // ------------------------------------------------------------------ первый экран
  // Пока документа нет, на месте холста — свой первый экран. Когда его показывать, говорит редактор: атрибут
  // data-editor-home у <html> — empty (документов нет), over (первый экран вызвали поверх документов) или пусто.
  const Start = (() => {
    const SIZES = [
      ['A4', 'для печати, 300 dpi', 2480, 3508, 300], ['Квадрат', '1080 × 1080', 1080, 1080, 72], ['История', '1080 × 1920', 1080, 1920, 72],
      ['Обложка', '1920 × 1080', 1920, 1080, 72], ['Визитка', '90 × 50 мм', 1063, 591, 300],
    ];
    const svg = (d) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
    const I = {
      open: svg('<rect x="3" y="5" width="18" height="14" rx="2.5"/><circle cx="8.5" cy="10" r="1.6"/><path d="m4 17 5-4.5 3.5 3 3-2.5L21 17"/>'),
      paste: svg('<rect x="5" y="4.5" width="14" height="16" rx="2.5"/><path d="M9 4.5V4a1.5 1.5 0 0 1 1.5-1.5h3A1.5 1.5 0 0 1 15 4v.5zM12 9.5v6.5M9.3 13.4 12 16l2.7-2.6"/>'),
      fresh: svg('<path d="M13 3H7.5A2.5 2.5 0 0 0 5 5.5v13A2.5 2.5 0 0 0 7.5 21h9a2.5 2.5 0 0 0 2.5-2.5V9zM13 3v6h6M12 12.5v5M9.5 15h5"/>'),
    };
    let box = null;
    const state = () => document.documentElement.dataset.editorHome || '';
    async function create(name, w, h, dpi) {
      try { await PC.exec('file.new', { name, width: w, height: h, resolution: dpi, background: 'white' }); backToEditor(); } catch (e) { toast('Не удалось создать документ: ' + e.message, true); }
    }
    function build() {
      box = document.createElement('section');
      box.className = 'st-start';
      box.setAttribute('aria-label', 'Начало работы');
      box.innerHTML = `<div class="st-start-in">
        <header><h1>С чего начнём?</h1><button type="button" class="st-start-x" data-a="close" aria-label="Вернуться к документу" title="Вернуться к документу">${ICON.x}</button></header>
        <div class="st-start-main">
          <button type="button" class="primary" data-a="open">${I.open}<b>Открыть картинку</b><small>PSD, JPG, PNG и другие. Можно просто перетащить сюда</small></button>
          <button type="button" data-a="paste">${I.paste}<kbd>Ctrl V</kbd><b>Вставить из буфера</b><small>Снимок экрана или скопированная картинка</small></button>
          <button type="button" data-a="new">${I.fresh}<b>Чистый лист</b><small>Свой размер, цвет фона и разрешение</small></button>
        </div>
        <h2>Готовые размеры</h2>
        <div class="st-start-sizes">${SIZES.map(([n, note, w, h], i) => { const k = 34 / Math.max(w, h); return `<button type="button" data-size="${i}"><i style="width:${Math.round(w * k)}px;height:${Math.round(h * k)}px"></i><span><b>${n}</b><small>${note}</small></span></button>`; }).join('')}</div>
        <div class="st-start-files" hidden><h2>Недавние <button type="button" class="st-link" data-a="files">Все файлы</button></h2><div class="st-start-grid"></div></div>
      </div>`;
      box.onclick = (e) => {
        const b = e.target.closest('button');
        if (!b) return;
        if (b.dataset.size) { const [n, , w, h, dpi] = SIZES[+b.dataset.size]; create(n, w, h, dpi); return; }
        if (b.dataset.file) { Files.load(b.dataset.file); return; }
        const act = {
          open: () => Files.pickLocal(), paste: () => pasteButton(), files: () => Files.show(true),
          new: () => newDocument().catch((x) => toast(x.message, true)),
          close: () => PC.call('ui.menu.invoke', { command: 'window.home' }).catch(() => {}),
        }[b.dataset.a];
        if (act) act();
      };
      root.appendChild(box);
    }
    async function recent() {
      if (!CFG.files) return;
      let l = [];
      try { l = (await Files.recent()).slice(0, 8); } catch { /* список недоступен: остальное работает */ }
      box.querySelector('.st-start-files').hidden = !l.length;
      box.querySelector('.st-start-grid').innerHTML = l.map((f) => `<button type="button" data-file="${esc(f.name)}" title="${esc(f.name)}"><span class="st-start-pic">${ICON.file}<img alt="" loading="lazy" src="${esc(Files.thumb(f))}"></span><b>${esc(f.name)}</b><small>${esc(fmtDate(f.modified))}</small></button>`).join('');
      box.querySelectorAll('img').forEach((i) => { i.onerror = () => i.remove(); });
    }
    function sync() {
      const s = state();
      if (!s) { if (box && !box.hidden) { box.hidden = true; root.classList.remove('starting'); backToEditor(); } return; }
      if (!box) build();
      box.querySelector('.st-start-x').hidden = s !== 'over';
      if (box.dataset.on === s && !box.hidden) return;
      box.dataset.on = s;
      box.hidden = false;
      root.classList.add('starting');
      recent();
    }
    return {
      shown: () => !!state(),
      watch() { new MutationObserver(sync).observe(document.documentElement, { attributes: true, attributeFilter: ['data-editor-home'] }); sync(); },
    };
  })();

  // ------------------------------------------------------------------ мои файлы на сервере
  // У каждого пользователя своя папка на сервере (api/files.php). Сохранение документа в редакторе
  // (Ctrl+S, Файл › Сохранить, Сохранить как) приходит сюда событием photocraft:save и уходит на сервер;
  // если сервер его не принял — файл сразу скачивается на компьютер, а копия остаётся в браузере.
  const fmtSize = (n) => (n < 1024 ? n + ' Б' : n < 1048576 ? Math.round(n / 1024) + ' КБ' : (n / 1048576).toFixed(1).replace('.', ',') + ' МБ');
  const fmtDate = (t) => {
    if (!t) return '';
    const d = new Date(t * 1000), now = new Date();
    const time = d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
    if (d.toDateString() === now.toDateString()) return 'сегодня, ' + time;
    return d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'short', year: d.getFullYear() === now.getFullYear() ? undefined : 'numeric' }) + ', ' + time;
  };

  // Окно с одним полем: имя файла. Возвращает имя, null (Отмена) или ASK_ALT (вторая кнопка).
  // ------------------------------------------------------------------ сохранение на этот компьютер
  // Chrome и Edge дают выбрать папку и потом писать в тот же файл; остальные браузеры скачивают файл в «Загрузки».
  const Disk = (() => {
    const files = new Map(); // документ → файл на диске, выбранный человеком
    const key = (n) => String(n || '').split(/[\\/]/).pop().replace(/\.[a-z0-9]{2,12}$/i, '').trim().toLowerCase();
    function download(name, bytes) {
      const url = URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = name;
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    }
    async function write(h, bytes) { const w = await h.createWritable(); await w.write(bytes); await w.close(); }
    return {
      knows: (n) => files.has(key(n)),
      forget: (n) => files.delete(key(n)),
      // Спрашивает папку и имя. Возвращает имя файла или null, если человек передумал.
      async saveAs(name, bytes) {
        if (typeof window.showSaveFilePicker === 'function') {
          let h = null;
          try { h = await window.showSaveFilePicker({ suggestedName: name }); } catch (e) {
            if (e && e.name === 'AbortError') return null;
            h = null; // браузер не дал выбрать папку — скачиваем
          }
          if (h) {
            await write(h, bytes);
            files.set(key(h.name), h);
            files.set(key(name), h); // в окне браузера имя могли поменять, а вкладка редактора помнит прежнее
            toast(`Сохранено на компьютер: «${h.name}». Ctrl+S теперь сохраняет в этот же файл.`);
            return h.name;
          }
        }
        download(name, bytes);
        toast(`Файл «${name}» скачан. Он в папке загрузок браузера.`);
        return name;
      },
      // Повторное сохранение в тот же файл.
      async save(name, bytes, quiet) {
        const h = files.get(key(name));
        await write(h, bytes);
        if (!quiet) toast(`Сохранено на компьютер: «${h.name}»`);
        return h.name;
      },
    };
  })();

  // Окно с одним полем: имя файла. Возвращает имя или null (Отмена). С where = true окно ещё спрашивает,
  // куда сохранить: имя — «Мои файлы» на сервере, { disk: имя } — этот компьютер.
  const PLACE_KEY = 'studio-save-place';
  const PLACE_ICONS = {
    disk: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/></svg>',
    server: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 18a4.5 4.5 0 0 1-.6-8.96 6 6 0 0 1 11.5 1.3A3.9 3.9 0 0 1 17.5 18z"/></svg>',
  };
  function askName(title, value, note, where) {
    return new Promise((resolve) => {
      const box = $('ask');
      const form = box.querySelector('form');
      const field = $('askInput');
      const ok = $('askOk');
      let places = form.querySelector('.st-places');
      if (!places) {
        places = document.createElement('div');
        places.className = 'st-places';
        places.innerHTML = `
          <button type="button" data-place="disk">${PLACE_ICONS.disk}<span><b>На компьютер</b><small>${typeof window.showSaveFilePicker === 'function' ? 'папку выберете сами' : 'в папку загрузок'}</small></span></button>
          <button type="button" data-place="server">${PLACE_ICONS.server}<span><b>В «Мои файлы»</b><small>на сервере, видны с любого устройства</small></span></button>`;
        form.querySelector('.st-row').before(places);
      }
      const alt = form.querySelector('[data-ref="askAlt"]');
      if (alt) alt.hidden = true;
      $('askTitle').textContent = title;
      $('askNote').textContent = where ? '' : (note || '');
      places.hidden = !where;
      ok.hidden = !!where;
      field.hidden = where === 'place';
      let last = 'disk';
      try { last = localStorage.getItem(PLACE_KEY) || last; } catch { /* память браузера закрыта */ }
      for (const b of places.children) b.classList.toggle('primary', b.dataset.place === last);
      field.value = value || '';
      box.hidden = false;
      // Выделено имя без расширения: его обычно и меняют.
      setTimeout(() => { if (where === 'place') { (places.querySelector('.primary') || places.firstElementChild).focus(); return; } field.focus(); const dot = field.value.lastIndexOf('.'); field.setSelectionRange(0, dot > 0 ? dot : field.value.length); }, 30);
      const done = (v) => { box.hidden = true; backToEditor(); form.onsubmit = null; places.onclick = null; $('askCancel').onclick = null; box.onkeydown = null; resolve(v); };
      const pick = (place) => {
        const name = field.value.trim();
        if (!name) { field.focus(); return; }
        if (!where) { done(name); return; }
        try { localStorage.setItem(PLACE_KEY, place); } catch { /* не запомнится */ }
        done(place === 'disk' ? { disk: name } : name);
      };
      form.onsubmit = (e) => { e.preventDefault(); pick(last); };
      places.onclick = (e) => { const b = e.target.closest('[data-place]'); if (b) pick(b.dataset.place); };
      $('askCancel').onclick = () => done(null);
      box.onkeydown = (e) => { if (e.key === 'Escape') { e.preventDefault(); done(null); } };
    });
  }

  // Копия в браузере, если сохранить на сервер не вышло (нет связи, сервер не принял файл).
  const Recovery = (() => {
    const open = () => new Promise((resolve, reject) => {
      if (!window.indexedDB) { reject(new Error('нет IndexedDB')); return; }
      const r = indexedDB.open('aiphotoshop', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('recovery');
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
    const run = async (mode, fn) => {
      const db = await open();
      return new Promise((resolve, reject) => {
        const tx = db.transaction('recovery', mode);
        const req = fn(tx.objectStore('recovery'));
        tx.oncomplete = () => { db.close(); resolve(req && req.result); };
        tx.onerror = () => { db.close(); reject(tx.error); };
      });
    };
    return {
      put: (v) => run('readwrite', (s) => s.put(v, 'last')).catch(() => {}),
      get: () => run('readonly', (s) => s.get('last')).catch(() => null),
      clear: () => run('readwrite', (s) => s.delete('last')).catch(() => {}),
    };
  })();

  function downloadBytes(name, bytes) {
    try {
      const url = URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = name;
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
      return true;
    } catch (e) { console.warn('AI Фото: скачивание не удалось', e); return false; }
  }

  const Files = (() => {
    // Типы файлов на сервере (как в api/files.php) и типы документов, которые приходят при сохранении.
    const EXT = /\.(psd|psb|pcraft|ora|kra|png|jpe?g|tiff?)$/i;
    let list = [];
    let last = null;                 // файл на сервере, открытый или сохранённый последним
    const mine = new Set();          // файлы сервера, открытые или сохранённые в этой вкладке
    const alias = new Map();         // имя в редакторе → имя на сервере, если сохранили под другим
    const fresh = new Set();         // открыты с сервера и ещё ни разу не сохранялись
    let saveAsNext = false;          // «Сохранить как» из окна «Мои файлы»
    let downloadNext = false;        // «На компьютер»: следующее сохранение — скачать
    let flagTimer = 0;
    let queue = Promise.resolve();   // сохранения по одному: окно с именем одно
    const api = (q) => CFG.files + (q ? '?' + q : '');
    const extOf = (n) => { const m = String(n || '').match(EXT); return m ? m[0].toLowerCase() : '.psd'; };
    const stem = (n) => String(n || '').replace(EXT, '').trim();
    // Имя на сервере всегда с расширением того, что сохраняется: содержимое от имени не меняется.
    const withExt = (name, like) => (stem(name) || stem(like) || 'Без названия') + extOf(like);
    async function json(r) {
      let j = null;
      try { j = await r.json(); } catch { /* ниже */ }
      if (!j) throw new Error(r.status === 413 ? 'Файл слишком большой для сервера: увеличьте client_max_body_size в nginx и post_max_size в PHP.' : `Сервер ответил ${r.status}: проверьте, что PHP обрабатывает api/files.php.`);
      if (!j.ok) { const e = new Error(j.error || 'Ошибка сервера'); e.exists = !!j.exists; e.login = !!j.login; throw e; }
      return j;
    }
    async function refresh() {
      const j = await json(await fetch(api(''), { credentials: 'same-origin', cache: 'no-store' }));
      list = Array.isArray(j.files) ? j.files : [];
      $('filesWho').textContent = j.user && j.user !== 'local' ? 'на сервере · пользователь ' + j.user : 'на сервере';
      return list;
    }
    function render() {
      const q = norm($('filesSearch').value).trim();
      const rows = list.filter((f) => !q || norm(f.name).includes(q));
      const box = $('filesList');
      if (!list.length) { box.innerHTML = '<p class="st-files-empty">Здесь будут ваши документы. Сохраните открытый документ кнопкой «Сохранить» или Ctrl+S — он появится в этом списке.</p>'; return; }
      if (!rows.length) { box.innerHTML = '<p class="st-files-empty">Ничего не найдено.</p>'; return; }
      box.innerHTML = rows.map((f, i) => `<div class="st-file" data-i="${i}" tabindex="0">
          <span class="st-file-icon">${ICON.file}</span>
          <span class="st-file-name">${esc(f.name)}</span>
          <span class="st-file-meta">${esc(fmtDate(f.modified))} · ${esc(fmtSize(f.size))}</span>
          <span class="st-file-acts"><button class="st-link" data-a="down" title="Скачать на компьютер">Скачать</button><button class="st-link" data-a="rename">Переименовать</button><button class="st-link danger" data-a="delete">Удалить</button></span>
        </div>`).join('');
      box.querySelectorAll('.st-file').forEach((row) => {
        const f = rows[+row.dataset.i];
        row.onclick = (e) => { if (!e.target.closest('button')) load(f.name); };
        row.onkeydown = (e) => { if (e.key === 'Enter' && e.target === row) load(f.name); };
        row.querySelector('[data-a="down"]').onclick = () => {
          const a = document.createElement('a');
          a.href = api('action=load&name=' + encodeURIComponent(f.name));
          a.download = f.name;
          document.body.appendChild(a);
          a.click();
          a.remove();
        };
        row.querySelector('[data-a="rename"]').onclick = () => rename(f.name);
        row.querySelector('[data-a="delete"]').onclick = () => remove(f.name);
      });
    }
    function updateFoot() {
      $('filesCurrent').textContent = last ? `Последний: «${last}»` : 'Сохраните документ (Ctrl+S) — он появится здесь.';
    }
    async function show(on = true) {
      $('files').hidden = !on;
      if (!on) return;
      $('filesList').innerHTML = '<p class="st-files-empty">Загружаю список…</p>';
      updateFoot();
      try { await refresh(); render(); } catch (e) { $('filesList').innerHTML = `<p class="st-files-empty err">${esc(e.message)}</p>`; }
      setTimeout(() => $('filesSearch').focus(), 30);
    }
    async function load(name) {
      try {
        toast('Открываю «' + name + '»…');
        const r = await fetch(api('action=load&name=' + encodeURIComponent(name)), { credentials: 'same-origin', cache: 'no-store' });
        if (!r.ok) await json(r);
        const bytes = new Uint8Array(await r.arrayBuffer());
        if (!openInEditor(name, bytes)) throw new Error('редактор не принял файл');
        mine.add(name);
        fresh.add(name);
        Disk.forget(name);
        last = name;
        show(false);
      } catch (e) { toast('Не удалось открыть: ' + e.message, true); }
    }
    async function upload(name, bytes, overwrite) {
      const r = await fetch(api('action=save&name=' + encodeURIComponent(name) + (overwrite ? '&overwrite=1' : '')), {
        method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/octet-stream' }, body: bytes,
      });
      return json(r);
    }
    // Флаги кнопок окна действуют на одно сохранение и недолго: если оно не случилось, они гаснут.
    function arm(which) {
      if (which === 'saveAs') saveAsNext = true; else downloadNext = true;
      clearTimeout(flagTimer);
      flagTimer = setTimeout(() => { saveAsNext = false; downloadNext = false; }, 120000);
    }
    let given = null;
    // Сохранение из редактора: документ приходит сюда.
    async function onSave(d) {
      const bytes = d.bytes;
      if (!(bytes instanceof Uint8Array) || !bytes.length) return;
      const appName = String(d.name || 'Без названия' + '.psd');
      if (downloadNext) {
        downloadNext = false;
        if (downloadBytes(appName, bytes)) toast('Файл «' + appName + '» скачан на компьютер.');
        return;
      }
      if (!saveAsNext && !d.saveAs && Disk.knows(appName)) {
        try { await Disk.save(appName, bytes); confirmSaved(d); return; } catch (e) { Disk.forget(appName); console.warn('AI Фото: файл на диске', e); }
      }
      const known = alias.get(appName) || appName;
      // Редактор сам говорит, какой командой сохраняют: «Сохранить как» всегда спрашивает, куда.
      const asked = saveAsNext || !!d.saveAs;
      saveAsNext = false;
      fresh.delete(known);
      let name = !asked && mine.has(known) ? known : null;
      let overwrite = !!name;
      try {
        if (!name) {
          const picked = given;
          given = null;
          const choice = picked || await askName('Сохранить как', known, '', true);
          if (choice && choice.disk) {
            const put = await Disk.saveAs(withExt(choice.disk, appName), bytes);
            if (!put) { notSaved(appName, bytes); return; }
            confirmSaved(d);
            if (put !== appName) await PC.exec('file.pageSaved', { from: appName, name: put }).catch(() => {});
            hintedAs(put);
            return;
          }
          if (!choice) { notSaved(appName, bytes); return; }
          name = withExt(choice, appName);
          if (!list.length) await refresh().catch(() => {});
          if (list.some((f) => f.name === name) && !mine.has(name) && !window.confirm(`Файл «${name}» уже есть в «Моих файлах». Заменить его?`)) { notSaved(appName, bytes); return; }
          overwrite = true;
        }
        const r = await upload(name, bytes, overwrite);
        mine.add(r.name);
        last = r.name;
        Disk.forget(r.name);
        hintedAs(r.name);
        confirmSaved(d);
        // Вкладка редактора получает имя файла на сервере; если не вышло — помним, под каким именем он лежит.
        if (r.name !== appName) {
          const renamed = await PC.exec('file.pageSaved', { from: appName, name: r.name }).then(() => true, () => false);
          if (renamed) alias.delete(appName); else alias.set(appName, r.name);
        } else alias.delete(appName);
        // Копия в браузере больше не нужна, если это тот же файл.
        Recovery.get().then((c) => { if (c && (c.name === r.name || c.name === appName)) Recovery.clear(); });
        toast('Сохранено в «Моих файлах»: «' + r.name + '»');
        if (!$('files').hidden) { await refresh().catch(() => {}); render(); updateFoot(); }
      } catch (e) {
        // Документ не должен пропасть: если сервер не принял его, файл сразу скачивается на компьютер.
        Recovery.put({ name: name || appName, data: bytes, time: Date.now() });
        downloadBytes(name || appName, bytes);
        if (e.login) toast('Войдите в систему, чтобы сохранять файлы на сервере. Файл скачан на компьютер.', true);
        else toast('Не удалось сохранить на сервере: ' + String(e.message).replace(/\.+$/, '') + '. Файл скачан на компьютер.', true);
      }
    }
    // Копия открытого документа на компьютер, без сохранения на сервере.
    async function downloadCopy() {
      if (!PC.ready()) return;
      arm('download');
      try { await saveCommand(false); } catch (e) { downloadNext = false; toast('Не удалось скачать: ' + e.message, true); }
    }
    async function save(saveAs) {
      if (!PC.ready()) return;
      if (saveAs) arm('saveAs');
      show(false);
      try { await saveCommand(saveAs); } catch (e) { saveAsNext = false; toast('Не удалось сохранить: ' + e.message, true); }
    }
    async function rename(name) {
      const to0 = await askName('Переименовать', name);
      if (!to0 || to0 === name) return;
      const to = withExt(to0, name);
      if (to === name) return;
      try {
        const r = await json(await fetch(api('action=rename'), { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, to }) }));
        const now = r.name || to;
        // Документ, открытый из этого файла, дальше сохраняется под новым именем.
        for (const [k, v] of alias) if (v === name) alias.set(k, now);
        if (mine.delete(name)) { mine.add(now); if (!alias.has(name)) alias.set(name, now); }
        if (fresh.delete(name)) fresh.add(now);
        if (last === name) last = now;
        await refresh(); render(); updateFoot();
      } catch (e) { toast('Не удалось переименовать: ' + e.message, true); }
    }
    async function remove(name) {
      if (!window.confirm(`Удалить «${name}»? Файл уйдёт в корзину на сервере.`)) return;
      try {
        await json(await fetch(api('action=delete'), { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name }) }));
        mine.delete(name);
        for (const [k, v] of alias) if (v === name) alias.delete(k);
        fresh.delete(name);
        if (last === name) last = null;
        await refresh(); render(); updateFoot();
      } catch (e) { toast('Не удалось удалить: ' + e.message, true); }
    }
    function pickLocal() {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = '.psd,.psb,.pcraft,.ora,.kra,.png,.jpg,.jpeg,.tif,.tiff,.webp,.gif,.bmp,.heic,.heif,.svg';
      input.onchange = async () => {
        const f = input.files && input.files[0];
        if (!f) return;
        try {
          if (!openInEditor(f.name, new Uint8Array(await f.arrayBuffer()))) throw new Error('редактор не принял файл');
          show(false);
          toast('Открыт «' + f.name + '». Сохраните его (Ctrl+S), чтобы он появился в «Моих файлах».');
        } catch (e) { toast('Не удалось открыть ' + f.name + ': ' + e.message, true); }
      };
      input.click();
    }
    async function offerRecovery() {
      const r = await Recovery.get();
      if (!r || !r.data) return;
      const when = new Date(r.time).toLocaleString('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
      const d = msg('note', `Файл «${esc(r.name)}» от ${esc(when)} не удалось сохранить на сервер — его копия осталась в браузере (и была скачана на компьютер). ` +
        '<span class="st-row"><button class="st-mini" data-a="open">Открыть копию</button><button class="st-mini" data-a="down">На компьютер</button><button class="st-mini danger" data-a="drop">Удалить копию</button></span>');
      d.querySelector('[data-a="open"]').onclick = () => {
        try {
          if (!openInEditor(r.name, r.data)) throw new Error('редактор не принял файл');
          d.remove();
          toast('Копия открыта. Сохраните её (Ctrl+S).');
        } catch (e) { toast('Не удалось открыть копию: ' + e.message, true); }
      };
      d.querySelector('[data-a="down"]').onclick = () => { downloadBytes(r.name, r.data); };
      d.querySelector('[data-a="drop"]').onclick = () => { Recovery.clear(); d.remove(); };
      setOpen(true);
    }
    function start() {
      if (!CFG.files) { $('filesBtn').hidden = true; return; }
      // Редактор отдаёт документы сюда, а не скачивает их.
      // (studio/bridge/studio_bridge.rs спрашивает window.STUDIO_SAVES; экспорт в PNG, JPEG, TIFF… скачивается.)
      window.STUDIO_SAVES = (path, bytes, saveAs) => {
        const name = String(path || '').split(/[\\/]/).pop();
        if (!/\.(psd|psb|pcraft|ora|kra)$/i.test(name) || !(bytes instanceof Uint8Array)) return false;
        window.dispatchEvent(new CustomEvent('photocraft:save', { detail: { name, path: String(path), token: 0, saveAs: !!saveAs, bytes: bytes.slice() } }));
        return true;
      };
      window.addEventListener('photocraft:save', (e) => {
        const d = (e && e.detail) || {};
        queue = queue.then(() => onSave(d)).catch((err) => console.warn('AI Фото: сохранение', err));
      });
      $('filesBtn').onclick = () => show(true);
      $('filesClose').onclick = () => show(false);
      $('files').addEventListener('pointerdown', (e) => { if (e.target === $('files')) show(false); });
      $('files').addEventListener('keydown', (e) => { if (e.key === 'Escape' && $('ask').hidden) { e.preventDefault(); show(false); } });
      $('filesSearch').addEventListener('input', render);
      $('filesNew').onclick = async () => { show(false); try { await newDocument(); } catch (e) { toast(e.message, true); } };
      $('filesUpload').onclick = pickLocal;
      $('filesSave').onclick = () => save(false);
      $('filesSaveAs').onclick = () => save(true);
      $('filesDownload').onclick = downloadCopy;
      // Браузер не должен предлагать «Сохранить страницу как…»: Ctrl+S получает редактор.
      window.addEventListener('keydown', (e) => { if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.key === 's' || e.key === 'S' || e.code === 'KeyS')) e.preventDefault(); }, true);
      offerRecovery();
      Start.watch();
    }
    return {
      start, show, save, load, pickLocal,
      recent: () => refresh(),
      thumb: (f) => api('action=thumb&name=' + encodeURIComponent(f.name) + '&v=' + f.modified),
      // Следующее сохранение PSD — под этим именем и без вопроса (имя назвал помощник по просьбе человека).
      nextName: (name, computer) => { if (computer) arm('download'); else { given = name; setTimeout(() => { given = null; }, 60000); } },
      put: async (name, bytes) => {
        if (!CFG.files) throw new Error('«Мои файлы» выключены');
        await refresh().catch(() => {});
        let n = name;
        for (let i = 2; list.some((f) => f.name === n) && i < 100; i++) n = name.replace(/(\.[a-z0-9]+)$/i, ` (${i})$1`);
        return (await upload(n, bytes, false)).name;
      },
    };
  })();

  // ------------------------------------------------------------------ тема и запуск
  const panelThemeOf = (themeId) => (themeId === 'brand' ? 'brand' : (DARK_THEMES.has(themeId) ? 'dark' : 'light'));
  function applyPanelTheme(themeId) {
    // Фирменная тема выбирается в редакторе (Окно › Тема › Тёмная тема); у панели — тот же вид.
    const brand = themeId === 'brand';
    root.dataset.theme = panelThemeOf(themeId);
    document.documentElement.classList.toggle('studio-brand', brand);
    renderThemeMenu(themeId);
  }
  // Список тем вместо кнопки солнце/луна: сначала наши три, потом остальные.
  const THEMES = [
    ['brand', 'Фирменная'], null,
    ['pro', 'Pro (Dark)'], ['proMedium', 'Pro (Medium Gray)'], ['proLightGray', 'Pro (Light Gray)'], ['proLight', 'Pro (Light)'],
    ['studio', 'Studio (Dark)'], ['studioLight', 'Studio (Light)'], ['classic', 'Classic'], ['solarizedDark', 'Solarized Dark'],
    ['adwaita', 'Adwaita (Light)'], ['adwaitaDark', 'Adwaita (Dark)'], ['breezeLight', 'Breeze Light'], ['breezeDark', 'Breeze Dark'],
    ['softDark', 'Soft Dark'], ['softLight', 'Soft Light'],
  ];
  const THEME_IDS = new Set(THEMES.filter(Boolean).map((t) => t[0]));
  const themeName = (label) => (L && L.text && L.text[label]) || label;
  function renderThemeMenu(current) {
    const menu = $('themeMenu');
    if (!menu) return;
    menu.innerHTML = THEMES.map((t) => (t
      ? `<button role="menuitemradio" aria-checked="${t[0] === current}" data-theme-id="${t[0]}">${esc(t[0] === 'brand' ? t[1] : themeName(t[1]))}</button>`
      : '<hr>')).join('');
    menu.querySelectorAll('button').forEach((b) => { b.onclick = () => { toggleThemeMenu(false); setTheme(b.dataset.themeId); }; });
  }
  function toggleThemeMenu(open) {
    const menu = $('themeMenu');
    if (!menu) return;
    const show = open == null ? menu.hidden : open;
    menu.hidden = !show;
    $('theme').setAttribute('aria-expanded', String(show));
  }
  // Градиент фирменной темы редактор рисует по размеру всего окна, а не только холста.
  function syncBackdrop() {
    const c = document.getElementById('photocraft_canvas');
    const n = window.__photocraftNative;
    if (!c || !n || typeof n.setBackdropFrame !== 'function') return;
    const r = c.getBoundingClientRect();
    try { n.setBackdropFrame(r.left, r.top, r.width, r.height, window.innerWidth, window.innerHeight); } catch { /* старая сборка */ }
  }
  async function setTheme(themeId) {
    if (!THEME_IDS.has(themeId)) themeId = DARK_THEMES.has(themeId) || /dark/i.test(themeId) ? 'pro' : 'proLight'; // тема из прошлых выпусков
    store.set('theme', themeId);
    applyPanelTheme(themeId);
    // Фирменная: панель и рамка страницы в цветах Dewiar, сам редактор — тёмный.
    if (PC.ready()) await PC.call('ui.set', { theme: themeId === 'brand' ? 'pro' : themeId }).catch(() => {});
  }
  window.addEventListener('resize', () => setTimeout(syncBackdrop, 50));

  // ------------------------------------------------------------------ версия программы
  // Номер сборки — рядом с названием. Зелёная точка — открыта последняя сборка с сервера; если там уже новее,
  // номер превращается в кнопку «обновить».
  const Version = (() => {
    const mine = Number(document.documentElement.dataset.build) || 0;
    let date = '';
    let newest = mine;
    let asked = 0;
    const b = $('ver');
    function paint() {
      if (!mine) return;
      const old = newest > mine;
      b.hidden = false;
      b.classList.toggle('old', old);
      b.querySelector('span').textContent = old ? `${mine} → ${newest} обновить` : String(mine);
      b.title = old ? `Открыта сборка ${mine}, на сервере уже ${newest}. Нажмите, чтобы обновить страницу.` : `Сборка ${mine}${date ? ' от ' + date : ''}. Это последняя сборка на сервере.`;
      b.setAttribute('aria-label', b.title);
      $('fab').title = `AI Фото, сборка ${mine}. Открыть помощника`;
    }
    async function check() {
      if (Date.now() - asked < 60000) return;
      asked = Date.now();
      try {
        const r = await fetch(fromRoot('index.php'), { cache: 'no-store', credentials: 'same-origin' });
        const m = r.ok && /data-build="(\d+)"/.exec(await r.text());
        if (m) { newest = Math.max(mine, Number(m[1])); paint(); }
      } catch { /* нет связи: проверим в другой раз */ }
    }
    b.onclick = () => {
      if (newest > mine) location.reload();
      else { asked = 0; check().then(() => { if (newest <= mine) toast(b.title); }); }
    };
    paint();
    fetch('studio/version.json', { cache: 'no-store' }).then((v) => (v.ok ? v.json() : null)).then((v) => { if (v && v.date) { date = String(v.date).split('-').reverse().join('.'); paint(); } }).catch(() => {});
    setTimeout(check, 4000);
    setInterval(check, 600000);
    window.addEventListener('focus', check);
    return { mine };
  })();

  async function status() {
    try {
      const r = await fetch(CFG.api, { credentials: 'same-origin' });
      const j = await r.json();
      if (j.ok) {
        if (Number(j.ctx) > 0) CTX = Number(j.ctx);
        if (j.source) $('sub').title = 'Откуда взята модель: ' + j.source;
        $('sub').textContent = 'Модель: ' + j.model;
      }
      else $('sub').textContent = j.login ? 'Нужно войти в систему' : (j.error || 'Нет связи с помощником');
    } catch {
      $('sub').textContent = 'Нет связи с сервером помощника';
    }
  }

  function autosize() { input.style.height = 'auto'; input.style.height = Math.min(160, input.scrollHeight) + 'px'; }

  // ------------------------------------------------------------------ весь экран
  // В обычной вкладке браузер сам забирает Ctrl+T, Ctrl+N, Ctrl+W и Ctrl+Shift+N/T (новая вкладка,
  // окно, закрыть). Во весь экран страница может попросить эти клавиши себе (Keyboard Lock, Chrome
  // и Edge) — тогда они работают как в Photoshop. Выйти — удерживать Esc (короткое нажатие Esc
  // остаётся редактору: отменить трансформирование и т. п.).
  const LOCK_KEYS = ['KeyT', 'KeyN', 'KeyW', 'KeyR', 'KeyL', 'Tab', 'Escape'];
  const isFull = () => !!document.fullscreenElement;
  async function enterFull() {
    try {
      if (!isFull()) await document.documentElement.requestFullscreen({ navigationUI: 'hide' });
      if (navigator.keyboard && navigator.keyboard.lock) {
        await navigator.keyboard.lock(LOCK_KEYS);
        toast('Весь экран: Ctrl+T, Ctrl+N, Ctrl+W работают в редакторе, а не в браузере. Выйти — удерживайте Esc.');
      } else {
        toast('Весь экран. Этот браузер не отдаёт Ctrl+T странице — используйте F9 (Свободное трансформирование). Выйти — Esc.');
      }
    } catch (e) { toast('Не удалось перейти во весь экран: ' + (e.message || e), true); }
  }
  async function exitFull() {
    try { if (navigator.keyboard && navigator.keyboard.unlock) navigator.keyboard.unlock(); if (isFull()) await document.exitFullscreen(); } catch { /* уже вышли */ }
  }
  function syncFullBtn() {
    const b = $('fullBtn');
    if (!b) return;
    b.innerHTML = isFull() ? ICON.shrink : ICON.expand;
    b.title = isFull() ? 'Выйти из полноэкранного режима (удерживайте Esc)' : 'Во весь экран (F11): Ctrl+T, Ctrl+N, Ctrl+W работают в редакторе, а не в браузере';
  }
  document.addEventListener('fullscreenchange', () => { if (!isFull() && navigator.keyboard && navigator.keyboard.unlock) navigator.keyboard.unlock(); syncFullBtn(); setTimeout(() => window.dispatchEvent(new Event('resize')), 100); });
  // F11 — наш полноэкранный режим (с клавишами Photoshop), а не браузерный.
  window.addEventListener('keydown', (e) => {
    if (e.key === 'F11' && !e.ctrlKey && !e.altKey && !e.metaKey) { e.preventDefault(); e.stopImmediatePropagation(); if (isFull()) exitFull(); else enterFull(); }
  }, true);
  // Замены сочетаний, которые браузер забирает себе (Ctrl+T, Ctrl+N…): те же команды под свободными клавишами.
  const SPARE_KEYS = [
    [(e) => e.key === 'F9' && !e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey, 'edit.freeTransform'],
    [(e) => e.key === 'F9' && e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey, 'edit.transform.again'],
    [(e) => e.code === 'KeyN' && e.ctrlKey && e.altKey && !e.shiftKey, 'file.new'],
    [(e) => e.code === 'KeyN' && e.ctrlKey && e.altKey && e.shiftKey, 'layer.new.layer'],
  ];
  window.addEventListener('keydown', (e) => {
    if (e.repeat || root.contains(document.activeElement) || !PC.ready()) return;
    const hit = SPARE_KEYS.find(([test]) => test(e));
    if (!hit) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    PC.call('ui.menu.invoke', { id: hit[1] }).catch((err) => toast(String(err.message || err), true));
  }, true);

  function mount() {
    document.body.appendChild(root);
    root.querySelectorAll('.st-seg button').forEach((b) => { b.onclick = () => setMode(b.dataset.mode); });
    $('eye').onclick = () => setEye(!attachScreen);
    initAgentMenu();
    $('hide').onclick = () => setOpen(false);
    $('fab').onclick = () => { setOpen(true); setBadge(false); };
    $('send').onclick = () => send();
    $('barBtn').onclick = () => setBar(!root.classList.contains('bar-open'));
    $('fullBtn').onclick = () => (isFull() ? exitFull() : enterFull());
    syncFullBtn();
    $('barSend').onclick = () => (busy ? send() : sendFromBar());
    $('barMode').onclick = () => setMode(mode === 'act' ? 'advice' : 'act');
    barInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); sendFromBar(); }
      if (e.key === 'Escape') { e.preventDefault(); setBar(false); }
    });
    $('clear').onclick = () => { if (!busy) { convo = []; showEmpty(); } };
    // Луна/солнце — между светлой и тёмной неоморфными; из фирменной — в светлую.
    $('theme').onclick = (e) => { e.stopPropagation(); toggleThemeMenu(); };
    document.addEventListener('pointerdown', (e) => { if (!e.target.closest || !e.target.closest('.st-theme-wrap')) toggleThemeMenu(false); }, true);
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') toggleThemeMenu(false); });
    input.addEventListener('input', autosize);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); }
    });
    setMode(mode);
    setEye(attachScreen);
    applyPanelTheme(store.get('theme', CFG.defaultTheme));
    showEmpty();
    status();
  }

  async function boot() {
    mount();
    // Ждём, пока WebAssembly загрузится и поставит мост.
    while (!PC.ready()) await sleep(200);
    await sleep(300);
    root.classList.add('ready');
    syncBackdrop();
    if (CFG.language) {
      await PC.exec('prefs.set', { values: { 'interface.language': CFG.language } })
        .catch(() => PC.exec('prefs.set', { path: 'interface.language', value: CFG.language }).catch(() => {}));
    }
    await setTheme(store.get('theme', CFG.defaultTheme));
    if (store.get('open', CFG.openOnStart)) setOpen(true);
    Files.start();
    commands().catch(() => {});
    watchDocuments();
  }

  // >>> feedback-kit 2 >>> (общий для всех программ: правится в ai-word/studio/build/feedback-kit, ставится apply.py)
  // ------------------------------------------------------------------ жук и лампочка: сообщения разработчику
  // «Жук» — сообщить об ошибке (со снимком экрана), «лампочка» — предложить идею. Сообщения уходят в
  // api/feedback.php и видны разработчику на его странице; ответы приходят в «Мои обращения».
  // Выключить: feedback: false в studio/config.js. Убрать кнопки поверх редактора: feedbackDock: false.
  const FB_APP = { id: 'ai-photoshop', name: 'AI Фото' };
  const FB_URL = CFG.feedback === false || CFG.feedback === '' ? '' : fromRoot(CFG.feedback || 'api/feedback.php');
  const FB_ICON = {
    bug: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="8" y="7" width="8" height="12" rx="4"/><path d="M9.5 7a2.5 2.5 0 0 1 5 0M12 11v8M8 11H4.5M8 15H4M8.6 17.8 5.5 20M16 11h3.5M16 15h4M15.4 17.8l3.1 2.2M9 5 7.5 3.5M15 5l1.5-1.5"/></svg>',
    idea: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18h6M10 21h4M12 3a6 6 0 0 0-3.5 10.9c.6.5 1 1.2 1 2.1h5c0-.9.4-1.6 1-2.1A6 6 0 0 0 12 3z"/></svg>',
  };
  const fbErrors = []; // последние ошибки страницы — прикладываются к сообщению об ошибке
  const fbNoteError = (text) => { if (text) { fbErrors.push(new Date().toISOString().slice(11, 19) + ' ' + String(text).slice(0, 400)); if (fbErrors.length > 12) fbErrors.shift(); } };
  window.addEventListener('error', (e) => fbNoteError((e.message || 'ошибка') + (e.filename ? ' @ ' + String(e.filename).split('/').pop() + ':' + e.lineno : '')));
  window.addEventListener('unhandledrejection', (e) => fbNoteError('promise: ' + ((e.reason && (e.reason.message || e.reason)) || '')));
  // Падение редактора (panic) видно только в консоли: холст просто замирает. Говорим об этом человеку.
  const fbConsoleError = console.error.bind(console);
  console.error = (...a) => {
    fbConsoleError(...a);
    try {
      const t = a.map((x) => (x && x.message) || String(x)).join(' ');
      if (/panicked at|RuntimeError: unreachable/.test(t)) { fbNoteError('редактор упал: ' + t.slice(0, 600)); fbCrashed(); }
    } catch { /* журнал не должен мешать работе */ }
  };
  let fbUnread = 0;

  // Запрос к серверу сообщений. Ошибка несёт причину: login — кончился вход, big — сервер не принял такой размер,
  // hard — повторять бесполезно (сервер понял запрос и отказал).
  async function fbFetch(body) {
    const stop = new AbortController();
    const timer = setTimeout(() => stop.abort(), 45000);
    const fail = (text, extra) => Object.assign(new Error(text), extra);
    let r;
    try {
      r = await fetch(FB_URL + (body ? '' : '?action=mine'), body
        ? { method: 'POST', credentials: 'same-origin', signal: stop.signal, headers: { 'Content-Type': 'application/json', 'X-Studio': '1' }, body: JSON.stringify(body) }
        : { credentials: 'same-origin', cache: 'no-store', signal: stop.signal });
    } catch { throw fail(navigator.onLine === false ? 'нет сети' : 'сервер не ответил', { net: true }); } finally { clearTimeout(timer); }
    const j = await r.json().catch(() => null);
    if (j && j.ok) return j;
    if (r.status === 401 || (r.redirected && /login/i.test(r.url))) throw fail('закончился вход в систему', { login: true });
    if (r.status === 413) throw fail('сообщение велико для сервера (413)', { big: true });
    throw fail((j && j.error) || 'сервер ответил ' + r.status, { hard: r.status === 400, big: !j && r.status === 400 });
  }

  // ---- неотправленные сообщения. Лежат в браузере и уходят сами, как только сервер снова их принимает; ящик общий
  // для всех наших программ (один сайт), поэтому сообщение дойдёт, даже если открыть потом другую программу.
  const FB_BOX = 'ai.feedback.outbox';
  let fbMemory = null;                                 // хранилище браузера недоступно или переполнено
  const fbBox = () => { if (fbMemory) return fbMemory; try { const a = JSON.parse(localStorage.getItem(FB_BOX) || '[]'); return Array.isArray(a) ? a : []; } catch { return []; } };
  function fbBoxSave(list) {
    fbMemory = null;
    for (const cut of [0, 1]) {
      try { localStorage.setItem(FB_BOX, JSON.stringify(cut ? list.map((x) => ({ ...x, body: { ...x.body, shot: '' } })) : list)); return; } catch { /* мало места — ещё раз без снимков */ }
    }
    fbMemory = list;
  }
  const fbDraft = (kind, text) => {
    const key = 'ai.feedback.draft.' + FB_APP.id + '.' + kind;
    try { if (text === undefined) return localStorage.getItem(key) || ''; if (text) localStorage.setItem(key, text); else localStorage.removeItem(key); } catch { /* без черновика */ }
    return '';
  };
  let fbMe = '';

  /** Уменьшает снимок так, чтобы всё сообщение прошло через обычный предел веб-сервера в 1 МБ. */
  async function fbFit(b64, limit) {
    let out = b64;
    for (const [side, q] of [[1600, 0.62], [1280, 0.55], [1000, 0.45], [760, 0.4]]) {
      if (!out || out.length <= limit) break;
      out = await new Promise((resolve) => {
        const img = new Image();
        img.onload = () => {
          const k = Math.min(1, side / Math.max(img.width, img.height));
          const c = document.createElement('canvas');
          c.width = Math.max(1, Math.round(img.width * k)); c.height = Math.max(1, Math.round(img.height * k));
          c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
          resolve(c.toDataURL('image/jpeg', q).split(',')[1] || '');
        };
        img.onerror = () => resolve('');
        img.src = 'data:image/jpeg;base64,' + b64;
      });
    }
    return out && out.length <= limit ? out : '';
  }

  /** Отправляет сообщение; если мешает размер — ещё раз с маленьким снимком и без него. */
  async function fbDeliver(body) {
    try { return await fbFetch(body); } catch (e) {
      if (!e.big && !(e.net && body.shot)) throw e;
      if (body.shot) {
        try { return await fbFetch({ ...body, shot: await fbFit(body.shot, 120000) }); } catch (e2) { if (!e2.big && !e2.net) throw e2; }
      }
      return fbFetch({ ...body, shot: '', chat: [], trace: [], meta: { ...body.meta, cut: 'снимок и разговор не прошли: ' + e.message } });
    }
  }

  let fbFlushing = false;
  async function fbFlush(loud) {
    if (fbFlushing || !FB_URL) return;
    const wait = fbBox();
    if (!wait.length) return;
    fbFlushing = true;
    let sent = 0;
    try {
      for (const it of wait) {
        if (it.me && fbMe && it.me !== fbMe) continue;   // писал другой человек за этим же компьютером
        try {
          await fbDeliver({ ...it.body, meta: { ...it.body.meta, delayed: `написано ${it.at}, не уходило: ${it.why} (попыток: ${it.tries})` } });
          sent += 1;
          fbBoxSave(fbBox().filter((x) => x.body.cid !== it.body.cid));
        } catch (e) {
          fbBoxSave(fbBox().map((x) => (x.body.cid === it.body.cid ? { ...x, tries: x.tries + 1, why: e.message } : x)).filter((x) => !(e.hard && x.body.cid === it.body.cid && x.tries > 5)));
          if (loud) toast('Пока не отправляется: ' + e.message, true);
          break;
        }
      }
    } finally { fbFlushing = false; }
    if (sent) toast(sent === 1 ? 'Сохранённое сообщение отправлено' : 'Сохранённые сообщения отправлены: ' + sent);
  }

  let fbCrashShown = false;
  function fbCrashed() {
    if (fbCrashShown || !FB_URL) return;
    fbCrashShown = true;
    root.classList.add('st-fb-late');
    const bar = document.createElement('div');
    bar.className = 'st-fb-crash';
    bar.setAttribute('role', 'alert');
    bar.innerHTML = '<span><b>Редактор остановился из-за внутренней ошибки.</b> Расскажите, что вы делали перед этим, — так мы её исправим.</span><button data-c="bug" class="st-fb-primary">Сообщить</button><button data-c="again">Перезагрузить</button><button data-c="hide" aria-label="Скрыть">×</button>';
    bar.onclick = (e) => {
      const c = e.target.closest('[data-c]');
      if (!c) return;
      if (c.dataset.c === 'bug') fbOpen('bug');
      else if (c.dataset.c === 'again') location.reload();
      else bar.remove();
    };
    root.appendChild(bar);
  }

  /** Разговор с помощником, как его видел человек, — последние реплики и шаги. */
  const fbChat = () => [...root.querySelectorAll('.st-msg, .st-act')].slice(-24).map((e) => ({
    who: e.classList.contains('user') ? 'человек' : e.classList.contains('st-act') ? (e.classList.contains('fail') ? 'шаг (ошибка)' : 'шаг') : e.classList.contains('err') ? 'ошибка' : 'помощник',
    text: e.textContent.trim().slice(0, 900),
  })).filter((x) => x.text);

  /** Снимок окна редактора покрупнее, чем для модели: на нём должны читаться подписи. */
  async function fbShot() {
    const keep = CFG.screenshotMax;
    CFG.screenshotMax = 1920;
    // Окно целиком средствами редактора (там, где помощнику обычно показывают не окно, а кадр или холст).
    const whole = async () => {
      try {
        const r = await withTimeout(PC.call('ui.screenshot', {}), 9000, 'снимок');
        const b64 = r && (r.png || r.pngBase64 || r.png_base64 || r.base64 || r.data);
        return typeof b64 === 'string' && b64.length > 100 ? await downscale('data:image/png;base64,' + b64) : null;
      } catch { return null; }
    };
    const usual = async () => { try { return await screenshot(); } catch { return null; } };
    try {
      const first = FB_APP.id === 'ai-aftereffects' ? whole : usual;
      return (await first()) || (await (first === whole ? usual : whole)());
    } finally { CFG.screenshotMax = keep; }
  }

  function fbMeta() {
    const sub = root.querySelector('[data-ref="sub"]');
    const lastErr = [...root.querySelectorAll('.st-msg.err')].pop();
    return {
      url: location.pathname + location.search,
      browser: navigator.userAgent,
      window: window.innerWidth + '×' + window.innerHeight + ' @' + (window.devicePixelRatio || 1),
      language: navigator.language || '',
      theme: root.dataset.theme || '',
      panel: root.classList.contains('open') ? 'открыта' : 'свёрнута',
      assistant: sub ? sub.textContent : '',
      assistantError: lastErr ? lastErr.textContent.slice(0, 400) : '',
      pageErrors: fbErrors.slice(),
    };
  }

  function fbDialog(html, label) {
    root.querySelector('.st-fb')?.remove();
    const box = document.createElement('div');
    box.className = 'st-fb';
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-modal', 'true');
    box.setAttribute('aria-label', label);
    box.innerHTML = `<div class="st-fb-box">${html}</div>`;
    const close = () => box.remove();
    // Щелчок мимо окна закрывает его, только если терять нечего.
    box.addEventListener('mousedown', (e) => { const t = box.querySelector('textarea'); if (e.target === box && !(t && t.value.trim())) close(); });
    box.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Escape') close(); });
    box.addEventListener('keyup', (e) => e.stopPropagation());
    box.addEventListener('keypress', (e) => e.stopPropagation());
    for (const ev of ['paste', 'copy', 'cut', 'wheel']) box.addEventListener(ev, (e) => e.stopPropagation());
    root.appendChild(box);
    return { box, close };
  }

  function fbOpen(kind) {
    if (!FB_URL) return;
    const bug = kind === 'bug';
    const { box, close } = fbDialog(`
      <div class="st-fb-head"><span class="st-fb-ico ${kind}">${FB_ICON[kind]}</span><b>${bug ? 'Сообщить об ошибке' : 'Предложить идею'}</b><button class="st-fb-x" data-fb="close" aria-label="Закрыть">×</button></div>
      <textarea data-fb="text" rows="5" maxlength="6000" placeholder="${bug ? 'Что вы делали и что пошло не так? Чем подробнее, тем быстрее исправим.' : 'Чего не хватает или что сделать удобнее?'}"></textarea>
      <label class="st-fb-check"><input type="checkbox" data-fb="withShot" ${bug ? 'checked' : ''}> Приложить снимок экрана</label>
      <div class="st-fb-shot" data-fb="shot"><span>Делаю снимок…</span></div>
      <label class="st-fb-check" data-fb="chatRow" hidden><input type="checkbox" data-fb="withChat" ${bug ? 'checked' : ''}> Приложить разговор с помощником (последние сообщения)</label>
      <p class="st-fb-hint">Сообщение${bug ? ', снимок и сведения о браузере' : ''} получит разработчик ${esc(FB_APP.name)}. Если на экране или в разговоре есть то, что нельзя показывать посторонним, снимите галочки.</p>
      <p class="st-fb-err" data-fb="err" hidden></p>
      <div class="st-fb-actions"><button data-fb="mine" class="st-fb-link">Мои обращения</button><span></span><button data-fb="close">Отмена</button><button data-fb="send" class="st-fb-primary">Отправить</button></div>`,
    bug ? 'Сообщить об ошибке' : 'Предложить идею');
    const q = (name) => box.querySelector(`[data-fb="${name}"]`);
    let shot = null;
    const showShot = () => {
      const on = q('withShot').checked;
      q('shot').hidden = !on;
      if (on) q('shot').innerHTML = shot ? `<img alt="Снимок экрана" src="data:image/jpeg;base64,${shot}">` : (shot === false ? '<span>Снимок сделать не удалось — опишите словами, что на экране.</span>' : '<span>Делаю снимок…</span>');
    };
    showShot();
    // Снимок не должен задерживать отправку: редактор мог и зависнуть.
    withTimeout(fbShot(), 12000, 'снимок').catch(() => null).then((s) => (s ? fbFit(s, 560000) : null)).then((s) => { shot = s || false; if (box.isConnected) showShot(); });
    const chat = fbChat();
    q('chatRow').hidden = !chat.length;
    q('text').value = fbDraft(kind);
    q('text').oninput = () => fbDraft(kind, q('text').value.trim());
    q('withShot').onchange = showShot;
    box.querySelectorAll('[data-fb="close"]').forEach((b) => { b.onclick = close; });
    q('mine').onclick = () => { close(); fbMine(); };
    q('send').onclick = async () => {
      const text = q('text').value.trim();
      if (text.length < 3) { q('text').focus(); toast('Напишите пару слов', true); return; }
      q('send').disabled = true;
      q('send').textContent = 'Отправляю…';
      q('err').hidden = true;
      const talk = q('withChat').checked && chat.length;
      const body = {
        action: 'send', kind, text, app: FB_APP.id, appName: FB_APP.name, cid: Date.now().toString(36) + Math.random().toString(36).slice(2, 10),
        build: document.documentElement.dataset.build || '',
        shot: q('withShot').checked && shot ? shot : '',
        chat: talk ? chat : [],
        trace: talk && typeof agentTrace !== 'undefined' ? agentTrace.slice(-8) : [],
        meta: fbMeta(),
      };
      try {
        await fbDeliver(body);
        close();
        toast(bug ? 'Спасибо! Сообщение об ошибке отправлено' : 'Спасибо! Идея отправлена');
      } catch (e) {
        if (e.hard) {
          q('send').disabled = false;
          q('send').textContent = 'Отправить';
          q('err').textContent = 'Не отправилось: ' + e.message;
          q('err').hidden = false;
          return;
        }
        fbBoxSave([...fbBox(), { me: fbMe, at: new Date().toLocaleString('ru-RU'), tries: 1, why: e.message, body }].slice(-20));
        box.querySelector('.st-fb-box').innerHTML = `<div class="st-fb-head"><b>Сообщение сохранено</b></div>
          <p>Сейчас оно не ушло: ${esc(e.message)}. Ничего писать заново не нужно — отправлю само, ${e.login ? 'как только вы снова войдёте в систему' : 'как только сервер его примет'}.</p>
          <div class="st-fb-actions">${e.login ? '<a href="/login" target="_blank" rel="noopener">Войти в новой вкладке</a>' : ''}<span></span><button data-fb="ok" class="st-fb-primary">Понятно</button></div>`;
        box.querySelector('[data-fb="ok"]').onclick = close;
      }
      fbDraft(kind, '');
      fbErrors.length = 0;
    };
    setTimeout(() => q('text').focus(), 30);
  }

  async function fbMine() {
    if (!FB_URL) return;
    const { box, close } = fbDialog(`
      <div class="st-fb-head"><b>Мои обращения</b><button class="st-fb-x" data-fb="close" aria-label="Закрыть">×</button></div>
      <div class="st-fb-list" data-fb="list"><p class="st-fb-hint">Загрузка…</p></div>
      <div class="st-fb-actions"><button data-fb="bug">${FB_ICON.bug} Ошибка</button><button data-fb="idea">${FB_ICON.idea} Идея</button><span></span><button data-fb="close">Закрыть</button></div>`, 'Мои обращения');
    box.querySelectorAll('[data-fb="close"]').forEach((b) => { b.onclick = close; });
    box.querySelector('[data-fb="bug"]').onclick = () => { close(); fbOpen('bug'); };
    box.querySelector('[data-fb="idea"]').onclick = () => { close(); fbOpen('idea'); };
    const list = box.querySelector('[data-fb="list"]');
    const waiting = () => fbBox().map((x) => `<div class="st-fb-item"><div class="st-fb-meta"><span>${esc(x.body.appName || '')} · ${esc(x.at)}</span><span class="st-fb-state question">Ждёт отправки: ${esc(x.why)}</span></div><div class="st-fb-text">${esc(x.body.text)}</div></div>`).join('');
    try {
      await fbFlush(true);
      const j = await fbFetch();
      const day = (iso) => { const d = new Date(iso); return isNaN(d) ? '' : d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' }); };
      list.innerHTML = waiting() + (j.items.length ? j.items.map((it) => `
        <div class="st-fb-item${it.reply && !it.replySeen ? ' fresh' : ''}">
          <div class="st-fb-meta"><span class="st-fb-ico ${it.kind === 'idea' ? 'idea' : 'bug'}">${FB_ICON[it.kind === 'idea' ? 'idea' : 'bug']}</span><span>${esc(it.appName || '')} · ${esc(day(it.created))}</span>
            <span class="st-fb-state${it.reply ? ' ' + esc(it.reply.status) : ''}">${it.reply ? esc(j.statuses[it.reply.status] || 'Ответ') : 'Получено, ждёт ответа'}</span></div>
          <div class="st-fb-text">${esc(it.text)}</div>
          ${it.reply && (it.reply.text || it.reply.build) ? `<div class="st-fb-reply"><b>Ответ разработчика${it.reply.build ? ' · ' + esc(it.reply.build) : ''}</b>${esc(it.reply.text || '')}</div>` : ''}
        </div>`).join('') : fbBox().length ? '' : '<p class="st-fb-hint">Пока ничего. Нашли ошибку — нажмите «жука», есть идея — «лампочку»: сообщение уйдёт разработчику, а ответ появится здесь.</p>');
      const fresh = j.items.filter((it) => it.reply && !it.replySeen).map((it) => it.id);
      if (fresh.length) fbFetch({ action: 'seen', ids: fresh }).then(() => fbBadge(0)).catch(() => {});
    } catch (e) {
      list.innerHTML = waiting() + `<p class="st-fb-hint">Не удалось загрузить: ${esc(e.message)}</p>`;
    }
  }

  function fbBadge(n) {
    fbUnread = n;
    root.querySelectorAll('.st-fb-badge').forEach((b) => { b.hidden = !n; b.textContent = n > 9 ? '9+' : String(n); });
  }

  function fbCheck() {
    if (!FB_URL || document.hidden) return;
    fbFetch().then((j) => {
      fbMe = j.me || fbMe;
      fbFlush();
      const was = fbUnread;
      fbBadge(j.unread || 0);
      if (j.unread > was) toast(j.unread === 1 ? 'Разработчик ответил на ваше обращение' : 'Есть ответы на ваши обращения');
    }).catch(() => {});
  }

  (function fbInit(attempt) {
    if (!FB_URL) return;
    const foot = root && root.querySelector('.st-foot');
    if (!foot) { if (attempt < 40) setTimeout(() => fbInit(attempt + 1), 250); return; }
    if (root.querySelector('.st-fb-row')) return;
    const row = document.createElement('div');
    row.className = 'st-fb-row';
    row.innerHTML = `<button data-fb="bug" title="Сообщить об ошибке: снимок экрана и ваш комментарий уйдут разработчику">${FB_ICON.bug}<span>Ошибка</span></button>`
      + `<button data-fb="idea" title="Предложить идею: чего не хватает, что сделать удобнее">${FB_ICON.idea}<span>Идея</span></button>`
      + '<button data-fb="mine" class="st-fb-link" title="Ваши сообщения и ответы разработчика">Мои обращения<i class="st-fb-badge" hidden></i></button>';
    foot.insertAdjacentElement('afterend', row);
    // Пара кнопок поверх редактора — пока панель свёрнута.
    if (CFG.feedbackDock !== false) {
      const dock = document.createElement('div');
      dock.className = 'st-fb-dock';
      dock.innerHTML = `<button data-fb="bug" title="Сообщить об ошибке" aria-label="Сообщить об ошибке">${FB_ICON.bug}<i class="st-fb-badge" hidden></i></button>`
        + `<button data-fb="idea" title="Предложить идею" aria-label="Предложить идею">${FB_ICON.idea}</button>`;
      root.appendChild(dock);
    }
    root.addEventListener('click', (e) => {
      const b = e.target.closest('.st-fb-row [data-fb], .st-fb-dock [data-fb]');
      if (!b) return;
      if (b.dataset.fb === 'mine' || (fbUnread > 0 && b.closest('.st-fb-dock') && b.dataset.fb === 'bug')) fbMine();
      else fbOpen(b.dataset.fb);
    });
    setTimeout(fbCheck, 4000);
    setInterval(fbCheck, 10 * 60 * 1000);
    // Неотправленное — чаще: каждую минуту, при возвращении на вкладку и когда появилась сеть.
    setInterval(() => { if (fbBox().length) fbFlush(); }, 60000);
    for (const ev of ['online', 'focus']) window.addEventListener(ev, () => { if (fbBox().length) fbFlush(); });
    // Редактор так и не загрузился — «жук» нужен именно сейчас.
    setTimeout(() => { if (!root.classList.contains('ready')) root.classList.add('st-fb-late'); }, 25000);
  })(0);
  // <<< feedback-kit <<<

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
