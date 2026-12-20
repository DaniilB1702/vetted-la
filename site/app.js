{
const { CATS, BANDS, PRESETS, MULT_KEYS, score, inspScore, clone } = window.Scoring;
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const LS = {
  get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
};

let D, today, EPOCH;
let S = LS.get('cleanla.settings', null) || { ...clone(PRESETS.strict), preset: 'strict' };
const favs = new Set(LS.get('cleanla.favs', []));
const F = { mode: 'simple', minOn: false, min: 93, hideBand: 0, hideVermin: false, hideStale: false, ...LS.get('cleanla.filters', {}) };
let R = [];               // результаты скоринга по индексу заведения
let byId = new Map();
let me = null;            // [lat,lng]
let listLimit = 150;
let band = 0;
let current = null;       // открытая карточка
let lastListView = 'list';

// ---------- Утилиты ----------
const dayToDate = d => new Date(EPOCH.getTime() + d * 864e5);
const fmtDate = d => dayToDate(d).toLocaleDateString('ru-RU', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const title = s => s.toLowerCase().replace(/(^|[\s\-/(&.])([a-zа-я])/g, (m, a, b) => a + b.toUpperCase()).replace(/'S\b/g, "'s");
const kindOf = t => /RESTAURANT/.test(t) ? 'rest' : /MKT|MARKET/.test(t) ? 'mkt' : 'other';
function typeRu(t) {
  let m = t.match(/RESTAURANT \(([\d\s+,-]+)\)\s*SEATS\s*(\w+) RISK/);
  const risk = { HIGH: 'высокий риск', MODERATE: 'средний риск', LOW: 'низкий риск' };
  if (m) return `Ресторан · ${m[1].replace(/\s/g, '').replace('-', '–')} мест · ${risk[m[2]] || ''}`;
  m = t.match(/FOOD MKT RETAIL \(([\d,+\s-]+)\s*SF\)\s*(\w+) RISK/);
  if (m) return `Продуктовый магазин · ${m[1].replace(/\s/g, '').replace('-', '–')} кв. футов · ${risk[m[2]] || ''}`;
  return title(t);
}
function dist(a, b) {
  const R = 3958.8, toR = Math.PI / 180;
  const dLat = (b[0] - a[0]) * toR, dLng = (b[1] - a[1]) * toR;
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * toR) * Math.cos(b[0] * toR) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(x));
}
const fmtDist = mi => mi < 0.2 ? Math.round(mi * 5280 / 3.281) + ' м' : (mi * 1.609).toFixed(1) + ' км';
const bandOf = k => BANDS.find(b => b.k === k) || { ru: 'Нет данных', color: '#9e9e9e' };
const appleRoute = f => `https://maps.apple.com/?daddr=${f[5]},${f[6]}&dirflg=d&q=${encodeURIComponent(title(f[1]))}`;
const applePlace = f => `https://maps.apple.com/?q=${encodeURIComponent(title(f[1]) + ' ' + title(f[2]))}&sll=${f[5]},${f[6]}&z=18`;
const googlePlace = f => `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(f[1] + ' ' + f[2] + ' ' + f[3])}`;

// ---------- Загрузка ----------
async function load() {
  const r = await fetch('data/data.json');
  const total = +r.headers.get('Content-Length') || 0;
  const reader = r.body.getReader();
  const chunks = []; let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value); got += value.length;
    $('ltext').textContent = (got / 1e6).toFixed(1) + ' МБ' + (total ? ' из ' + (total / 1e6).toFixed(1) : '');
    $('lbar').style.width = total ? (got / total * 100) + '%' : Math.min(95, got / 8e4) + '%';
  }
  const text = new TextDecoder().decode(await new Blob(chunks).arrayBuffer());
  D = JSON.parse(text);
  EPOCH = new Date(D.meta.epoch + 'T00:00:00Z');
  const now = new Date();
  today = Math.floor((Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) - EPOCH.getTime()) / 864e5);
  spreadDupes();
  D.f.forEach((f, i) => { byId.set(f[0], i); f.kind = kindOf(D.types[f[7]]); f.hay = norm(f[1] + ' ' + f[2] + ' ' + f[3] + ' ' + f[4]); f.hayC = f.hay.replace(/ /g, ''); });
  const src = D.meta.sources[0];
  $('dataInfo').textContent = `${D.f.length.toLocaleString('ru-RU')} мест · проверки до ${new Date(D.meta.to).toLocaleDateString('ru-RU', { month: 'long', year: 'numeric' })}`;
  $('dataInfo').title = `Источник: LA County Public Health, ${src.title} (обновлено ${src.modified}). Сборка ${D.meta.built}.`;
  $('loading').remove();
}

function rescore() {
  R = D.f.map(f => score(S, D.codes, f, today));
}

// ---------- Карта (MapLibre + векторные карты OpenFreeMap) ----------
const darkMQ = matchMedia('(prefers-color-scheme: dark)');
// Слои карты. «Стандарт» — подробная цветная карта OpenFreeMap Liberty; «Спутник» — снимки Esri World Imagery
// с подписями и дорогами из той же векторной карты поверх; «Светлая»/«Тёмная» — минималистичные.
const OFM = 'https://tiles.openfreemap.org/styles/';
const LAYERS = {
  std:   { ru: 'Стандарт' },
  sat:   { ru: 'Спутник' },
  light: { ru: 'Светлая' },
  dark:  { ru: 'Тёмная' },
};
let layer = LAYERS[LS.get('cleanla.layer')] ? LS.get('cleanla.layer') : 'std';
const styleCache = {};
async function getJSON(u) { return styleCache[u] ||= fetch(u).then(r => r.json()); }
async function buildStyle(k) {
  if (k === 'light') return OFM + 'positron';
  if (k === 'dark') return OFM + 'dark';
  if (k === 'std') return OFM + 'liberty';
  const base = structuredClone(await getJSON(OFM + 'liberty'));
  const keep = l => l.type === 'symbol' || (l.type === 'line' && /^(road|highway|bridge|tunnel)_/.test(l.id) && !/casing/.test(l.id));
  const top = base.layers.filter(keep).map(l => {
    if (l.type === 'line') { l.paint = { ...l.paint, 'line-color': 'rgba(255,255,255,.35)' }; }
    if (l.type === 'symbol' && l.paint) { l.paint = { ...l.paint, 'text-color': '#fff', 'text-halo-color': 'rgba(0,0,0,.75)', 'text-halo-width': 1.4 }; }
    return l;
  });
  base.sources.sat = { type: 'raster', tileSize: 256, maxzoom: 19,
    tiles: ['https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'],
    attribution: 'Снимки © Esri, Maxar, Earthstar Geographics' };
  base.layers = [{ id: 'sat', type: 'raster', source: 'sat' }, ...top];
  return base;
}
const map = new maplibregl.Map({
  container: 'map', style: OFM + (layer === 'dark' ? 'dark' : layer === 'light' ? 'positron' : 'liberty'), center: [-118.30, 34.05], zoom: 11.5,
  attributionControl: false, dragRotate: false, pitchWithRotate: false, maxZoom: 19,
});
map.touchZoomRotate.disableRotation();
map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');
map.addControl(new maplibregl.AttributionControl({ compact: false,
  customAttribution: 'Данные: LA County Public Health' }), 'bottom-right');
const mapReady = new Promise(r => map.once('load', r));
let meMarker = null, selMarker = null, favMarkers = [];

// Подкрашиваем positron под Apple Карты: голубая вода, мягкая зелень парков
function tintBasemap() {
  const set = (id, prop, v) => { if (map.getLayer(id)) try { map.setPaintProperty(id, prop, v); } catch {} };
  if (layer === 'light') {
    set('background', 'background-color', '#f5f4f0');
    set('water', 'fill-color', '#b9d8f2');
    set('park', 'fill-color', '#d9ecd0');
    set('landcover_wood', 'fill-color', '#d6e8cd');
    set('building', 'fill-color', '#ecebe6');
    set('highway_motorway_inner', 'line-color', '#ffe6a3');
    set('highway_motorway_bridge_inner', 'line-color', '#ffe6a3');
  }
}

const bandExpr = v => ['step', v, BANDS[3].color, S.caution, BANDS[2].color, S.ok, BANDS[1].color, S.safe, BANDS[0].color];

// Несколько лицензий по одному адресу (бар + кухня и т.п.) имеют одинаковые координаты:
// раскладываем их по маленькому кругу, чтобы точки и цифры не накладывались.
// Для маршрутов остаются настоящие координаты f[5], f[6]; f.p — позиция на карте.
function spreadDupes() {
  // Группируем точки ближе ~9 м друг к другу (сетка + соседние ячейки), затем раскладываем
  // группу «подсолнухом» вокруг её центра — цифры больше не налезают друг на друга.
  const CELL = 9, mLat = 110540, cells = new Map(), groups = [];
  const key = (x, y) => x + ':' + y;
  D.f.forEach((f, i) => {
    const mLng = 111320 * Math.cos(f[5] * Math.PI / 180);
    const x = f[6] * mLng / CELL, y = f[5] * mLat / CELL, cx = Math.floor(x), cy = Math.floor(y);
    let g = null;
    for (let dx = -1; dx <= 1 && !g; dx++) for (let dy = -1; dy <= 1 && !g; dy++) {
      for (const gi of cells.get(key(cx + dx, cy + dy)) || []) {
        const G = groups[gi];
        if (Math.hypot(G.x - x, G.y - y) <= 1) { g = G; break; }
      }
    }
    if (!g) { g = { x, y, ids: [] }; groups.push(g); (cells.get(key(cx, cy)) || cells.set(key(cx, cy), []).get(key(cx, cy))).push(groups.length - 1); }
    g.ids.push(i);
  });
  for (const g of groups) {
    const n = g.ids.length;
    const lat0 = g.ids.reduce((a, i) => a + D.f[i][5], 0) / n, lng0 = g.ids.reduce((a, i) => a + D.f[i][6], 0) / n;
    const mLng = 111320 * Math.cos(lat0 * Math.PI / 180);
    g.ids.forEach((i, j) => {
      const f = D.f[i];
      if (n === 1) { f.p = [f[6], f[5]]; return; }
      const r = 13 * Math.sqrt(j + 0.5), a = j * 2.39996 - Math.PI / 2;
      f.p = [lng0 + r * Math.cos(a) / mLng, lat0 + r * Math.sin(a) / mLat];
    });
  }
}

function geojson() {
  const feats = [];
  for (let i = 0; i < D.f.length; i++) {
    if (!passes(i)) continue;
    const f = D.f[i], r = R[i];
    feats.push({ type: 'Feature', geometry: { type: 'Point', coordinates: f.p },
      properties: { i, s: r.s ?? 0, c: bandOf(r.band).color } });
  }
  return { type: 'FeatureCollection', features: feats };
}

let handlersBound = false;
function addLayers() {
  if (map.getSource('places')) return;
  map.addSource('places', { type: 'geojson', data: geojson(), cluster: true, clusterMaxZoom: 14, clusterRadius: 46,
    clusterProperties: { sum: ['+', ['get', 's']] } });
  const avg = ['/', ['get', 'sum'], ['get', 'point_count']];
  map.addLayer({ id: 'cl', type: 'circle', source: 'places', filter: ['has', 'point_count'], paint: {
    'circle-color': bandExpr(avg),
    'circle-radius': ['step', ['get', 'point_count'], 15, 10, 18, 50, 22, 200, 27, 1000, 32],
    'circle-stroke-color': '#fff', 'circle-stroke-width': 2.5, 'circle-opacity': .95,
  } });
  map.addLayer({ id: 'cl-n', type: 'symbol', source: 'places', filter: ['has', 'point_count'], layout: {
    'text-field': ['get', 'point_count_abbreviated'], 'text-font': ['Noto Sans Bold'], 'text-size': 12.5, 'text-allow-overlap': true,
  }, paint: { 'text-color': '#fff' } });
  map.addLayer({ id: 'pt', type: 'circle', source: 'places', filter: ['!', ['has', 'point_count']], paint: {
    'circle-color': ['get', 'c'],
    'circle-radius': ['interpolate', ['linear'], ['zoom'], 11, 5, 15, 8, 16, 13, 18, 15],
    'circle-stroke-color': '#fff', 'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 11, 1.5, 16, 2.5],
  } });
  map.addLayer({ id: 'pt-n', type: 'symbol', source: 'places', minzoom: 16, filter: ['!', ['has', 'point_count']], layout: {
    'text-field': ['to-string', ['get', 's']], 'text-font': ['Noto Sans Bold'], 'text-size': 12, 'text-allow-overlap': false, 'text-padding': 1,
  }, paint: { 'text-color': '#fff' } });

  if (handlersBound) return;
  handlersBound = true;
  map.on('click', 'cl', async e => {
    const ft = e.features[0];
    const z = await map.getSource('places').getClusterExpansionZoom(ft.properties.cluster_id);
    map.easeTo({ center: ft.geometry.coordinates, zoom: z + 0.3, padding: mapPadding() });
  });
  const pop = new maplibregl.Popup({ closeButton: false, closeOnClick: false, offset: 12, className: 'tip' });
  map.on('click', 'pt', e => { pop.remove(); pick(e.features[0].properties.i); });
  for (const id of ['cl', 'pt']) {
    map.on('mouseenter', id, () => { map.getCanvas().style.cursor = 'pointer'; });
    map.on('mouseleave', id, () => { map.getCanvas().style.cursor = ''; pop.remove(); });
  }
  map.on('mousemove', 'pt', e => {
    if (matchMedia('(hover: none)').matches) return;
    const p = e.features[0].properties, f = D.f[p.i];
    pop.setLngLat(e.features[0].geometry.coordinates).setHTML(`<b>${esc(title(f[1]))}</b><span style="color:${p.c}">${p.s}</span>`).addTo(map);
  });
}

// Выбранное место рисуется отдельным маркером точно на месте точки — саму точку скрываем,
// чтобы цифра не дублировалась.
function hideSelectedPoint() {
  mapReady.then(() => {
    const base = ['!', ['has', 'point_count']];
    const f = current == null ? base : ['all', base, ['!=', ['get', 'i'], current]];
    for (const id of ['pt', 'pt-n']) if (map.getLayer(id)) map.setFilter(id, f);
  });
}

function refreshMap() {
  mapReady.then(() => {
    addLayers();
    map.getSource('places').setData(geojson());
    map.setPaintProperty('cl', 'circle-color', bandExpr(['/', ['get', 'sum'], ['get', 'point_count']]));
    hideSelectedPoint();
  });
  drawFavs();
}
const buildMarkers = refreshMap;

// Переключение слоя карты
async function setLayer(k) {
  if (!LAYERS[k]) return;
  layer = k; LS.set('cleanla.layer', k);
  document.querySelectorAll('#layers [data-layer]').forEach(b => b.classList.toggle('on', b.dataset.layer === k));
  document.body.dataset.layer = k;
  const st = await buildStyle(k);
  map.setStyle(st, { diff: false });
  map.once('style.load', () => { tintBasemap(); addLayers(); refreshMap(); });
}
map.on('load', async () => {
  tintBasemap();
  if (layer === 'sat') setLayer('sat');
});
document.body.dataset.layer = layer;
$('layersBtn').onclick = e => { e.stopPropagation(); $('layers').classList.toggle('open'); };
$('layers').onclick = e => { const b = e.target.closest('[data-layer]'); if (b) { setLayer(b.dataset.layer); $('layers').classList.remove('open'); } };
document.addEventListener('click', e => { if (!e.target.closest('#layers,#layersBtn')) $('layers').classList.remove('open'); });
document.querySelectorAll('#layers [data-layer]').forEach(b => b.classList.toggle('on', b.dataset.layer === layer));
function pin(cls, html) { const el = document.createElement('div'); el.className = cls; el.innerHTML = html; return el; }

function drawFavs() {
  favMarkers.forEach(m => m.remove()); favMarkers = [];
  for (const id of favs) {
    const i = byId.get(id); if (i == null) continue;
    const f = D.f[i], r = R[i];
    const el = pin('favpin', `<div style="--c:${bandOf(r.band).color}"><span>${r.s ?? '—'}</span><em>★</em><b>${esc(title(f[1]))}</b></div>`);
    el.addEventListener('click', ev => { ev.stopPropagation(); pick(i); });
    favMarkers.push(new maplibregl.Marker({ element: el, anchor: 'left', offset: [-14, 0] }).setLngLat(f.p).addTo(map));
  }
  $('favCount').textContent = favs.size ? favs.size : '';
  $('favBadge').textContent = favs.size ? favs.size : '';
}

function passesF(i) {
  const f = D.f[i], r = R[i], last = f[9][0];
  if (F.minOn && (last[1] ?? 0) < F.min) return false;
  if (F.hideBand && r.band >= F.hideBand) return false;
  if (F.hideVermin && last[4].some(v => D.codes[v >> 4][2] === 'vermin')) return false;
  if (F.hideStale && r.stale) return false;
  return true;
}

function passes(i, skipF) {
  const f = D.f[i], r = R[i];
  if (!skipF && !passesF(i)) return false;
  const type = norm($('q').value) ? 'all' : $('fType').value;   // при поиске ищем среди всех типов
  if (type !== 'all' && f.kind !== type) return false;
  if (band === 1 && r.band !== 1) return false;
  if (band === 2 && !(r.band === 1 || r.band === 2)) return false;
  if (band === 4 && r.band !== 4) return false;
  const m = matches();
  if (m && !m.has(i)) return false;
  return true;
}

// ---------- Поиск, терпимый к написанию ----------
// Апострофы, точки, дефисы, регистр и диакритика не важны («Daves», «Dave’s», «dave s» — одно и то же);
// если точных совпадений нет — допускаем опечатку в 1–2 буквы.
function norm(s) {
  return String(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/['’‘`´ʼ.]/g, '').replace(/&/g, ' and ').replace(/[^a-z0-9а-яё]+/g, ' ').trim();
}
function lev(a, b, max) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i]; let best = i;
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      best = Math.min(best, cur[j]);
    }
    if (best > max) return max + 1;
    prev = cur;
  }
  return prev[b.length];
}
let mKey = null, mSet = null, mFuzzy = false;
const mTier = new Map();   // 0 — совпало название, 1 — адрес/город/ZIP, 2 — похожее написание
function matches() {
  const q = norm($('q').value);
  if (q === mKey) return mSet;
  mKey = q; mFuzzy = false; mTier.clear();
  if (!q) return (mSet = null);
  const toks = q.split(' '), qc = q.replace(/ /g, '');
  const tokIn = (hay, t) => t.length === 1 ? (' ' + hay + ' ').includes(' ' + t + ' ') : t.length === 2 ? (' ' + hay).includes(' ' + t) : hay.includes(t);
  D.f.forEach((f, i) => {
    f.nm ??= norm(f[1]);
    if (toks.every(t => tokIn(f.nm, t)) || (qc.length >= 4 && f.nm.replace(/ /g, '').includes(qc))) mTier.set(i, 0);
    else if (toks.every(t => tokIn(f.hay, t)) || (qc.length >= 4 && f.hayC.includes(qc))) mTier.set(i, 1);
  });
  if ([...mTier.values()].filter(v => v === 0).length < 10) {
    D.f.forEach((f, i) => {
      if (mTier.has(i)) return;
      const words = f.nm.split(' ');
      const ok = toks.every(t => {
        if (tokIn(f.nm, t)) return true;
        if (t.length < 4) return false;
        const max = t.length >= 8 ? 2 : 1;
        return words.some(w => lev(t, w, max) <= max || lev(t, w.slice(0, t.length), max) <= max);
      }) && toks.some(t => t.length >= 4);
      if (ok) { mTier.set(i, 2); mFuzzy = true; }
    });
  }
  return (mSet = new Set(mTier.keys()));
}

// ---------- Список ----------
function item(i) {
  const f = D.f[i], r = R[i], b = bandOf(r.band), last = f[9][0];
  const d = me ? ' · ' + fmtDist(dist(me, [f[5], f[6]])) : '';
  return `<li data-i="${i}">
    <span class="sc" style="background:${b.color}">${r.s ?? '—'}</span>
    <div class="t"><b>${esc(title(f[1]))}</b><small>${esc(title(f[2]))}, ${esc(f[3])}${d}</small>
      <small class="m"><span style="color:${b.color};font-weight:600">${b.ru}</span> · округ ${last[1] ?? '—'} ${esc(last[2])} · ${fmtDate(last[0])}${r.stale ? ' · давно' : ''}</small></div>
    <button class="star ${favs.has(f[0]) ? 'on' : ''}" data-fav="${esc(f[0])}" aria-label="В избранное"><svg><use href="#i-star"/></svg></button>
  </li>`;
}

function renderList() {
  const searching = !!norm($('q').value);
  const bounds = $('fBounds').checked && !searching ? map.getBounds() : null;
  let idx = [], hidden = 0;
  for (let i = 0; i < D.f.length; i++) {
    if (!passes(i, true)) continue;
    if (bounds && !bounds.contains([D.f[i][6], D.f[i][5]])) continue;
    if (!passesF(i)) { hidden++; continue; }
    idx.push(i);
  }
  const sort = searching ? 'near' : $('fSort').value;
  if (sort === 'dist' && !me) { locate(); }
  const c = map.getCenter(), from = me || [c.lat, c.lng];
  const cmp = {
    safe: (a, b) => (R[b].s ?? -1) - (R[a].s ?? -1),
    unsafe: (a, b) => (R[a].s ?? 999) - (R[b].s ?? 999),
    dist: me ? (a, b) => dist(me, [D.f[a][5], D.f[a][6]]) - dist(me, [D.f[b][5], D.f[b][6]]) : null,
    near: (a, b) => (mTier.get(a) - mTier.get(b)) || dist(from, [D.f[a][5], D.f[a][6]]) - dist(from, [D.f[b][5], D.f[b][6]]),
    recent: (a, b) => D.f[b][9][0][0] - D.f[a][9][0][0],
    name: (a, b) => D.f[a][1].localeCompare(D.f[b][1]),
  }[sort];
  if (cmp) idx.sort(cmp);
  const counts = [0, 0, 0, 0, 0];
  idx.forEach(i => counts[R[i].band]++);
  $('count').innerHTML = (searching ? `<span class="srt">Сначала совпадения в названии, ${me ? 'ближе к вам' : 'ближе к центру карты'}${mFuzzy ? ', затем похожие написания' : ''}</span>` : '') +
    `<b>${idx.length.toLocaleString('ru-RU')}</b> мест` +
    BANDS.map(b => `<span><i style="background:${b.color}"></i>${counts[b.k]}</span>`).join('') +
    (hidden ? `<button class="hidden-n" data-goto="settings">скрыто ${hidden.toLocaleString('ru-RU')}</button>` : '');
  $('list').innerHTML = idx.slice(0, listLimit).map(item).join('') ||
    `<li class="empty">Ничего не найдено. ${bounds ? 'Отдалите карту или выключите «Только в области карты».' : ''}</li>`;
  $('more').hidden = idx.length <= listLimit;
}

function renderFavs() {
  const ids = [...favs].map(id => byId.get(id)).filter(i => i != null);
  ids.sort((a, b) => me ? dist(me, [D.f[a][5], D.f[a][6]]) - dist(me, [D.f[b][5], D.f[b][6]]) : (R[b].s ?? 0) - (R[a].s ?? 0));
  $('favList').innerHTML = ids.length ? ids.map(i => item(i).replace('</div>', `<small class="hrs" data-h="${i}"></small></div>`)).join('')
    : '<li class="empty">Пока пусто. Откройте заведение и нажмите ★.</li>';
  ids.forEach(async i => {
    const el = document.querySelector(`[data-h="${i}"]`);
    try {
      const h = await Hours.lookup(D.f[i]);
      const st = h && Hours.status(Hours.parse(h.hours));
      if (el && st) el.innerHTML = st.open ? `<span class="open">Открыто до ${st.until}</span>` : `<span class="closed">Закрыто${st.next ? ' · откроется ' + st.next : ''}</span>`;
    } catch {}
  });
}

function toggleFav(id) {
  favs.has(id) ? favs.delete(id) : favs.add(id);
  LS.set('cleanla.favs', [...favs]);
  drawFavs();
  document.querySelectorAll(`[data-fav="${CSS.escape(id)}"]`).forEach(b => b.classList.toggle('on', favs.has(id)));
  if (view === 'fav') renderFavs();
}

// ---------- Карточка заведения ----------
const ico = n => `<svg><use href="#i-${n}"/></svg>`;
const bandK = s => s >= S.safe ? 1 : s >= S.ok ? 2 : s >= S.caution ? 3 : 4;

function catBars(f) {
  const used = f[9].slice(0, Math.max(1, S.n));
  const agg = {};
  for (const ins of used) for (const v of ins[4]) {
    const cat = D.codes[v >> 4][2];
    const w = Scoring.vioWeight(S, cat, v & 15);
    if (w <= 0) continue;
    agg[cat] = agg[cat] || { n: 0, w: 0 }; agg[cat].n++; agg[cat].w += w;
  }
  const rows = Object.entries(agg).sort((a, b) => b[1].w - a[1].w);
  if (!rows.length) return '<div class="card"><p class="good">В учтённых проверках нет нарушений, которые влияют на оценку.</p></div>';
  const max = rows[0][1].w;
  return `<div class="card bars">${rows.map(([c, a]) => `<div class="bar-row"><span>${CATS[c]?.ru || c}</span><b>${a.n}</b>
    <div><i style="width:${Math.max(4, a.w / max * 100)}%;background:${CATS[c]?.color}"></i></div></div>`).join('')}</div>`;
}

const SEV = p => p >= 11 ? 'критическое' : p >= 3 ? 'серьёзное' : p === 2 ? 'умеренное' : 'незначительное';
const ptsWord = n => n % 10 === 1 && n % 100 !== 11 ? 'балл' : [2, 3, 4].includes(n % 10) && ![12, 13, 14].includes(n % 100) ? 'балла' : 'баллов';
const fmtW = w => (w % 1 ? w.toFixed(1).replace('.', ',') : String(w));

function inspHtml(ins, k) {
  const s = inspScore(S, D.codes, ins);
  const vs = ins[4].map(v => { const c = D.codes[v >> 4], p = v & 15; return { c, p, w: Math.round(Scoring.vioWeight(S, c[2], p) * 10) / 10 }; })
    .sort((a, b) => b.w - a.w);
  const cnt = vs.filter(v => v.w > 0).length;
  return `<details class="insp" ${k < 2 ? 'open' : ''}>
    <summary><b>${fmtDate(ins[0])}</b><span class="sc" style="background:${bandOf(bandK(s)).color}">${s}</span>
      <small>${ins[3] ? 'По запросу владельца' : 'Плановая'} · округ поставил ${ins[1] ?? '—'} ${esc(ins[2])} · ${cnt ? cnt + ' нар.' : 'без нарушений'}</small></summary>
    ${vs.length ? `<ul class="vio">${vs.map(({ c, p, w }) => {
      const cls = c[2] === 'closure' || c[2] === 'impound' || w >= 15 ? 'p11' : w >= 6 ? 'p3' : w >= 3 ? 'p2' : 'p1';
      const county = c[2] === 'closure' ? 'закрытие' : c[2] === 'impound' ? 'изъятие' : p ? `−${p} ${ptsWord(p)}, ${SEV(p)}` : 'без баллов';
      return `<li><span class="pts ${cls}">${w ? '−' + fmtW(w) : '0'}</span>
      <div><b>${esc(c[3] || CATS[c[2]]?.ru)}</b><small>${esc(CATS[c[2]]?.ru || '')} · округ: ${county} · пункт ${esc(c[0])}</small></div></li>`;
    }).join('')}</ul>` : ''}
  </details>`;
}

function ring(s, color) {
  const C = 2 * Math.PI * 48, v = s == null ? 0 : s / 100;
  return `<div class="ring" style="--c:${color}"><svg viewBox="0 0 112 112">
    <circle class="tr" cx="56" cy="56" r="48" fill="none" stroke-width="12"/>
    <circle class="pr" cx="56" cy="56" r="48" fill="none" stroke-width="12" stroke-linecap="round"
      stroke-dasharray="${C}" stroke-dashoffset="${C}" data-off="${C * (1 - v)}"/></svg>
    <div><b>${s ?? '—'}</b><small>из 100</small></div></div>`;
}

const isPhone = () => matchMedia('(max-width:760px)').matches;

function mapPadding() {
  if (isPhone()) {
    const tb = $('tabbar').offsetHeight, pk = $('peek').hidden ? 0 : $('peek').offsetHeight + 10;
    return { top: 120, bottom: tb + pk + 30, left: 30, right: 30 };
  }
  return { left: $('side').offsetWidth + 24, top: 40, bottom: 40, right: 60 };
}
function focusMap(f) {
  map.easeTo({ center: f.p, zoom: Math.max(map.getZoom(), 16.5), padding: mapPadding(), duration: 700 });
}

function openDetail(i, noHash) {
  const f = D.f[i], r = R[i], b = bandOf(r.band), last = f[9][0];
  current = i;
  if (!noHash && location.hash !== '#' + f[0]) history.replaceState(null, '', '#' + f[0]);
  const offAvg = Math.round(f[9].reduce((a, x) => a + (x[1] || 0), 0) / f[9].length);
  const totalV = f[9].reduce((a, x) => a + x[4].length, 0);
  const reasons = [...r.reasons.filter(x => x.cap), ...r.reasons.filter(x => x.p)];
  $('v-detail').innerHTML = `
    <div class="dnav"><button class="back" id="back">${ico('back')}${{ map: 'Карта', list: 'Места', fav: 'Избранное', settings: 'Настройки' }[lastListView]}</button>
      <button class="star ${favs.has(f[0]) ? 'on' : ''}" data-fav="${esc(f[0])}" aria-label="В избранное">${ico('star')}</button></div>
    <h2 class="dtitle">${esc(title(f[1]))}</h2>
    <p class="sub">${esc(title(f[2]))}, ${esc(f[3])}${me ? ' · ' + fmtDist(dist(me, [f[5], f[6]])) : ''}</p>
    <span class="chip">${esc(typeRu(D.types[f[7]]))}</span>
    <div class="hero" style="--c:${b.color}">
      ${ring(r.s, b.color)}
      <div><h3>${b.ru}</h3>
        <p>Округ поставил ${last[1] ?? '—'} ${esc(last[2])} · ${fmtDate(last[0])}</p>
        <p>Пресет «${esc(PRESETS[S.preset]?.ru || 'Свои настройки')}», учтено проверок: ${Math.min(S.n, f[9].length)}${r.per?.length > 1 ? ` (${r.per.join(' → ')})` : ''}</p></div>
    </div>
    ${reasons.length ? `<ul class="reasons">${reasons.map(x => x.cap
      ? `<li class="cap"><em>≤${x.cap}</em><span>${esc(x.t)}</span></li>`
      : `<li><em>${x.p}</em><span>${esc(x.t)}</span></li>`).join('')}</ul>` : ''}
    <div class="actions">
      <a class="btn primary" href="${appleRoute(f)}" target="_blank" rel="noopener">${ico('car')}Маршрут</a>
      ${contactBtn(f)}
      <button class="btn onmap" id="onMap">${ico('pin')}На карте</button>
      <a class="btn" href="${applePlace(f)}" target="_blank" rel="noopener">${ico('map')}Apple Карты</a>
    </div>
    <h4 class="sect">Часы и контакты</h4>
    <div id="hours" class="card"><p class="muted">Ищу часы работы…</p></div>
    <div class="facts">
      <div><small>Проверок за 3 года</small><b>${f[9].length}</b></div>
      <div><small>Средний балл округа</small><b>${offAvg}</b></div>
      <div><small>Всего нарушений</small><b>${totalV}</b></div>
      <div><small>Владелец</small><b class="sm">${esc(title(f[8]))}</b></div>
    </div>
    <h4 class="sect">На что жаловались инспекторы</h4>
    ${catBars(f)}
    <h4 class="sect">История проверок</h4>
    <p class="how">Каждая проверка начинается со 100. За каждое найденное нарушение отнимаются баллы — число слева. Оно рассчитано по вашим настройкам строгости, поэтому обычно больше, чем снимал округ (его баллы — в серой строке). Справа — итог проверки.</p>
    ${f[9].map(inspHtml).join('')}
    <p class="src">Источник: LA County Public Health, Environmental Health. ID ${esc(f[0])}. Pasadena, Long Beach и Vernon проверяют собственные департаменты, их здесь нет.</p>`;
  $('back').onclick = closeDetail;
  $('onMap').onclick = () => { if (isPhone()) { setTab('map'); showPeek(i); } else map.easeTo({ center: f.p, zoom: 17.5, padding: mapPadding(), duration: 600 }); };
  setView('detail');
  $('views').scrollTop = 0;
  requestAnimationFrame(() => requestAnimationFrame(() => {
    const pr = document.querySelector('.ring .pr'); if (pr) pr.style.strokeDashoffset = pr.dataset.off;
  }));
  focusMap(f);
  if (selMarker) selMarker.remove();
  hideSelectedPoint();
  selMarker = new maplibregl.Marker({ element: pin('sel', `<div style="--c:${b.color}"><b>${r.s ?? '—'}</b></div>`), anchor: 'center' })
    .setLngLat(f.p).addTo(map);
  loadHours(f);
}

// Часы/телефон/сайт: сначала из заранее собранных данных OSM (f[11]), иначе — запрос к Overpass
async function getInfo(f) {
  if (f.info !== undefined) return f.info;
  const pre = f[11];
  if (pre) return (f.info = { hours: pre[0], phone: pre[1], web: pre[2], name: title(f[1]) });
  try { f.info = await Hours.lookup(f); } catch (e) { return null; }
  return f.info;
}
function contactBtn(f) {
  const ph = f[11] && f[11][1];
  return ph ? `<a class="btn" href="tel:${esc(ph.replace(/[^\d+]/g, ''))}">${ico('phone')}Позвонить</a>` : '';
}
async function loadHours(f) {
  const el = $('hours');
  try {
    const h = await getInfo(f);
    if (current == null || D.f[current] !== f) return;
    if (!h) { el.innerHTML = `<p class="muted">Этого места нет в OpenStreetMap. Часы работы есть в <a href="${applePlace(f)}" target="_blank" rel="noopener">Apple Картах</a>.</p>`; return; }
    const week = Hours.parse(h.hours), st = Hours.status(week), rows = Hours.rows(week);
    const today = Hours.laNow().day;
    el.innerHTML = `
      ${st ? `<div class="hrow">${ico('clock')}<span class="${st.open ? 'open' : 'closed'}">${st.open ? 'Открыто до ' + st.until : 'Закрыто' + (st.next ? ' · откроется ' + st.next : '')}</span></div>` : ''}
      ${rows ? `<table class="wk">${rows.map(([d, t], k) => `<tr class="${k === today ? 'today' : ''}"><td>${d}</td><td>${esc(t)}</td></tr>`).join('')}</table>`
        : h.hours ? `<div class="hrow">${ico('clock')}<span>${esc(h.hours)}</span></div>` : `<div class="hrow">${ico('clock')}<span class="muted">Часы не указаны</span></div>`}
      ${h.phone ? `<div class="hrow">${ico('phone')}<a href="tel:${esc(h.phone.replace(/[^\d+]/g, ''))}">${esc(h.phone)}</a></div>` : ''}
      ${h.web ? `<div class="hrow">${ico('globe')}<a href="${esc(h.web)}" target="_blank" rel="noopener">${esc(h.web.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, ''))}</a></div>` : ''}
      ${h.cuisine ? `<p class="muted tiny">Кухня: ${esc(h.cuisine.replace(/;/g, ', ').replace(/_/g, ' '))}</p>` : ''}
      <p class="muted tiny">Данные OpenStreetMap. Перед поездкой сверьте в <a href="${applePlace(f)}" target="_blank" rel="noopener">Apple Картах</a> или <a href="${googlePlace(f)}" target="_blank" rel="noopener">Google</a>.</p>`;
  } catch (e) {
    el.innerHTML = `<p class="muted">Сервер OpenStreetMap не ответил. <a href="#" id="retryH">Повторить</a> или посмотрите в <a href="${applePlace(f)}" target="_blank" rel="noopener">Apple Картах</a>.</p>`;
    $('retryH').onclick = ev => { ev.preventDefault(); el.innerHTML = '<p class="muted">Ищу…</p>'; loadHours(f); };
  }
}

function closeDetail() {
  const i = current;
  history.replaceState(null, '', location.pathname);
  if (isPhone() && lastListView === 'map' && i != null) { setTab('map'); showPeek(i); return; }
  clearSel();
  setView(lastListView);
}
function clearSel() {
  current = null;
  if (selMarker) { selMarker.remove(); selMarker = null; }
  hideSelectedPoint();
}

// ---------- Карточка места поверх карты (телефон) ----------
function pick(i) { if (isPhone()) showPeek(i); else openDetail(i); }
function selectOnMap(i) {
  const f = D.f[i], r = R[i], b = bandOf(r.band);
  current = i;
  if (selMarker) selMarker.remove();
  hideSelectedPoint();
  selMarker = new maplibregl.Marker({ element: pin('sel', `<div style="--c:${b.color}"><b>${r.s ?? '—'}</b></div>`), anchor: 'center' })
    .setLngLat(f.p).addTo(map);
}
function hoursLine(h) {
  if (!h || !h.hours) return '';
  const st = Hours.status(Hours.parse(h.hours));
  if (!st) return '';
  return st.open ? `<span class="open">Открыто</span> до ${st.until}` : `<span class="closed">Закрыто</span>${st.next ? ' · откроется ' + st.next : ''}`;
}
function showPeek(i) {
  const f = D.f[i], r = R[i], b = bandOf(r.band), pk = $('peek');
  selectOnMap(i);
  const ph = f[11] && f[11][1];
  pk.innerHTML = `<div class="pk" id="pkOpen">
      <span class="sc" style="background:${b.color}">${r.s ?? '—'}</span>
      <div><h3>${esc(title(f[1]))}</h3><p>${b.ru} · ${esc(title(f[2]))}${me ? ' · ' + fmtDist(dist(me, [f[5], f[6]])) : ''}</p>
        <p id="pkHours">${f[11] ? hoursLine(getInfoSync(f)) || esc(typeRu(D.types[f[7]])) : esc(typeRu(D.types[f[7]]))}</p></div>
      <button class="x" id="pkClose" aria-label="Закрыть">${ico('x')}</button>
    </div>
    <div class="pa">
      <a class="primary" href="${appleRoute(f)}" target="_blank" rel="noopener">${ico('car')}Маршрут</a>
      ${ph ? `<a href="tel:${esc(ph.replace(/[^\d+]/g, ''))}">${ico('phone')}Звонок</a>` : ''}
      <button id="pkMore">Подробнее</button>
    </div>`;
  pk.hidden = false;
  document.body.dataset.peek = '1';
  $('pkClose').onclick = e => { e.stopPropagation(); hidePeek(); };
  $('pkOpen').onclick = $('pkMore').onclick = () => { lastListView = 'map'; openDetail(i); };
  focusMap(f);
  if (!f[11]) getInfo(f).then(h => { if (current === i && $('pkHours')) { const l = hoursLine(h); if (l) $('pkHours').innerHTML = l; } });
}
function getInfoSync(f) { const p = f[11]; return p ? { hours: p[0], phone: p[1], web: p[2] } : null; }
function hidePeek() {
  $('peek').hidden = true;
  delete document.body.dataset.peek;
  clearSel();
}

// ---------- Настройки ----------
const FIELDS = [
  ['Что учитывать', [
    ['n', 'Сколько последних проверок', 1, 6, 1],
    ['decay', 'Вес старых проверок (0 — только последняя)', 0, 1, 0.05],
  ]],
  ['Штраф за нарушение по тяжести', [
    ['w1', 'Мелкое (1 балл округа)', 0, 5, 0.5],
    ['w2', 'Критичное (2 балла)', 0, 15, 0.5],
    ['w4', 'Серьёзное (4 балла)', 0, 30, 1],
    ['w3', 'Множество серьёзных', 0, 30, 1],
    ['w11', 'Угроза здоровью (11 баллов)', 0, 80, 1],
    ['wClosure', 'Приостановка / закрытие', 0, 80, 1],
    ['wImpound', 'Изъятие продуктов', 0, 40, 1],
  ]],
  ['Множители по категориям', MULT_KEYS.map(k => ['mult.' + k, CATS[k].ru, 0, 4, 0.1])],
  ['Повторы и потолки (100 = выключено)', [
    ['repeat', 'Штраф за повтор критичной проблемы', 0, 20, 1],
    ['capVermin', 'Потолок, если были вредители', 0, 100, 1],
    ['capClosure', 'Потолок после закрытия / угрозы здоровью', 0, 100, 1],
    ['closureMonths', '…если это было за последние N мес.', 3, 36, 1],
    ['capMajor', 'Потолок при серьёзном нарушении в последней проверке', 0, 100, 1],
    ['capGrade', 'Потолок при оценке B/C', 0, 100, 1],
    ['staleMonths', 'Считать «давно не проверяли» после, мес.', 3, 24, 1],
    ['stalePenalty', 'Штраф за давнюю проверку', 0, 20, 1],
  ]],
  ['Границы вердиктов', [
    ['safe', '«Безопасно» от', 50, 100, 1],
    ['ok', '«Приемлемо» от', 40, 100, 1],
    ['caution', '«С осторожностью» от', 20, 100, 1],
  ]],
];
const getP = p => p.split('.').reduce((o, k) => o[k], S);
const setP = (p, v) => { const ks = p.split('.'); ks.slice(0, -1).reduce((o, k) => o[k], S)[ks.at(-1)] = v; };

const PRESET_DESC = {
  standard: 'Почти как официальная оценка A/B/C: считается только последняя проверка.',
  strict: 'Серьёзные нарушения, вредители и повторяющиеся проблемы сильно снижают индекс.',
  paranoid: 'Максимум строгости: учитываются 4 проверки, любой критичный эпизод заметен.',
};
const sw = (id, on, label, sub = '') => `<label class="toggle"><span>${label}${sub ? `<small>${sub}</small>` : ''}</span>
  <input type="checkbox" data-f="${id}" ${on ? 'checked' : ''}><i></i></label>`;

function hiddenCount() {
  let hidden = 0, total = 0;
  for (let i = 0; i < D.f.length; i++) { if (!passes(i, true)) continue; total++; if (!passesF(i)) hidden++; }
  return [hidden, total];
}

function renderSettings() {
  const [hid, tot] = hiddenCount();
  const scoring = F.mode === 'simple'
    ? `<div class="presetcards">${Object.entries(PRESETS).map(([k, p]) => `<button data-preset="${k}" class="pc ${S.preset === k ? 'on' : ''}">
        <span class="radio"></span><span><b>${p.ru}</b><small>${PRESET_DESC[k]}</small></span></button>`).join('')}
        ${S.preset === 'custom' ? `<button class="pc on" data-mode="advanced"><span class="radio"></span><span><b>Свои настройки</b><small>Настроены в расширенном режиме. Нажмите, чтобы изменить.</small></span></button>` : ''}</div>`
    : `<div class="seg" id="presets">${Object.entries(PRESETS).map(([k, p]) => `<button data-preset="${k}" class="${S.preset === k ? 'on' : ''}">${p.ru}</button>`).join('')}
        ${S.preset === 'custom' ? '<button class="on" disabled>Свои</button>' : ''}</div>
      ${FIELDS.map(([h, fs]) => `<fieldset><legend>${h}</legend><div class="fs">${fs.map(([p, l, mn, mx, st]) => `
        <label class="sl"><span>${l}</span><output>${getP(p)}</output><input type="range" data-p="${p}" min="${mn}" max="${mx}" step="${st}" value="${getP(p)}"></label>`).join('')}
        ${h.startsWith('Повторы') ? `<label class="sl"><span>Вредители: где искать</span><select data-p="verminScope">
          <option value="last" ${S.verminScope === 'last' ? 'selected' : ''}>только в последней проверке</option>
          <option value="any" ${S.verminScope === 'any' ? 'selected' : ''}>в любой учтённой</option></select></label>` : ''}
      </div></fieldset>`).join('')}
      <details class="group method"><summary>Как считается индекс</summary><ol>
        <li>Берутся последние <i>N</i> проверок за 3 года. Для каждой: 100 минус сумма штрафов.</li>
        <li>Штраф = вес по тяжести (баллы округа: 1 — мелкое, 2 — критичное, 4 — серьёзное, 11 — угроза здоровью; приостановка и изъятие отдельно) × множитель категории.</li>
        <li>Проверки усредняются с затуханием: последняя важнее старых.</li>
        <li>Если критичная проблема повторяется в нескольких проверках, добавляется штраф.</li>
        <li>Потолки: вредители, закрытия, серьёзные нарушения или оценка B/C ограничивают максимум.</li>
        <li>Если место давно не проверяли, это небольшой штраф.</li></ol></details>`;
  $('settingsBody').innerHTML = `
    <div class="seg" id="mode"><button data-mode="simple" class="${F.mode === 'simple' ? 'on' : ''}">Простой</button>
      <button data-mode="advanced" class="${F.mode === 'advanced' ? 'on' : ''}">Расширенный</button></div>
    <h4 class="sect">Как оценивать</h4>
    ${scoring}
    <h4 class="sect">Не показывать на карте и в списке</h4>
    <div class="group form">
      ${sw('minOn', F.minOn, 'Низкий балл санэпидемстанции', 'По последней проверке округа')}
      ${F.minOn ? `<label class="sl inset"><span>Скрывать, если балл ниже</span><output>${F.min}</output>
        <input type="range" data-f="min" min="70" max="100" step="1" value="${F.min}">
        <small class="scale"><span>70 · C</span><span>80 · B</span><span>90 · A</span><span>100</span></small></label>` : ''}
      <div class="frow"><span>По индексу Vetted</span>
        <div class="seg small" data-fseg="hideBand">
          <button data-v="0" class="${F.hideBand === 0 ? 'on' : ''}">Всё видно</button>
          <button data-v="4" class="${F.hideBand === 4 ? 'on' : ''}">Без «Избегать»</button>
          <button data-v="3" class="${F.hideBand === 3 ? 'on' : ''}">Только хорошие</button></div></div>
      ${sw('hideVermin', F.hideVermin, 'Вредители в последней проверке', 'Грызуны, насекомые, птицы')}
      ${sw('hideStale', F.hideStale, 'Давно не проверяли', `Последняя проверка старше ${S.staleMonths} мес.`)}
    </div>
    <p class="hint center">${hid ? `Скрыто <b>${hid.toLocaleString('ru-RU')}</b> из ${tot.toLocaleString('ru-RU')} мест.` : 'Сейчас ничего не скрыто.'}</p>`;
}

let rescoreT;
function settingsChanged(rerender) {
  LS.set('cleanla.settings', S); LS.set('cleanla.filters', F);
  clearTimeout(rescoreT);
  rescoreT = setTimeout(() => { rescore(); refreshMap(); renderList(); if (rerender && view === 'settings') renderSettings(); }, 200);
}

$('settingsBody').addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.mode) { F.mode = b.dataset.mode; LS.set('cleanla.filters', F); renderSettings(); return; }
  if (b.dataset.preset) { S = { ...clone(PRESETS[b.dataset.preset]), preset: b.dataset.preset }; renderSettings(); settingsChanged(true); return; }
  const seg = b.closest('[data-fseg]');
  if (seg) { F[seg.dataset.fseg] = +b.dataset.v; renderSettings(); settingsChanged(true); }
});
$('settingsBody').addEventListener('input', e => {
  const t = e.target, out = t.parentElement.querySelector('output');
  if (t.dataset.f) {
    F[t.dataset.f] = t.type === 'checkbox' ? t.checked : +t.value;
    if (out) out.textContent = t.value;
    if (t.type === 'checkbox') renderSettings();
    settingsChanged(t.type !== 'checkbox');
    return;
  }
  const p = t.dataset.p; if (!p) return;
  setP(p, t.type === 'range' ? +t.value : t.value);
  if (out) out.textContent = t.value;
  if (S.preset !== 'custom') { S.preset = 'custom'; document.querySelectorAll('#presets button').forEach(x => x.classList.remove('on')); }
  settingsChanged();
});

// ---------- Вид / навигация ----------
let view = 'list';
function setView(v) {
  if (v !== 'detail') lastListView = v;
  view = v;
  document.body.dataset.view = v;
  document.querySelectorAll('.view').forEach(s => s.classList.toggle('on', s.id === 'v-' + v));
  document.querySelectorAll('#tabs button').forEach(b => b.classList.toggle('on', b.dataset.view === v || (v === 'detail' && b.dataset.view === lastListView)));
  document.body.dataset.tab = v;
  document.querySelectorAll('#tabbar button').forEach(b => b.classList.toggle('on', b.dataset.tab === (v === 'detail' ? lastListView : v)));
  if (v === 'fav') renderFavs();
  if (v === 'settings') renderSettings();
}
$('tabs').addEventListener('click', e => {
  const v = e.target.closest('button')?.dataset.view; if (!v) return;
  if (current != null) closeDetail();
  setView(v); $('views').scrollTop = 0;
});

// ---------- Нижние вкладки (телефон) ----------
function setTab(t) {
  if (t === 'map') {
    if (view === 'detail') { const i = current; history.replaceState(null, '', location.pathname); if (i != null) { current = i; } }
    lastListView = 'map';
    document.body.dataset.tab = 'map';
    document.querySelectorAll('#tabbar button').forEach(b => b.classList.toggle('on', b.dataset.tab === 'map'));
    requestAnimationFrame(() => map.resize());
    return;
  }
  if (!$('peek').hidden) hidePeek();
  if (current != null && view === 'detail') clearSel();
  setView(t); $('views').scrollTop = 0;
}
$('tabbar').addEventListener('click', e => { const t = e.target.closest('button')?.dataset.tab; if (t) setTab(t); });
$('mapSearch').onclick = () => { setTab('list'); setTimeout(() => $('q').focus(), 50); };

document.addEventListener('click', e => {
  const g = e.target.closest('[data-goto]');
  if (g) { setView(g.dataset.goto); $('views').scrollTop = 0; return; }
  const fb = e.target.closest('[data-fav]');
  if (fb) { e.stopPropagation(); toggleFav(fb.dataset.fav); return; }
  const li = e.target.closest('li[data-i]');
  if (li) openDetail(+li.dataset.i);
});

map.on('click', e => {
  if (!isPhone() || $('peek').hidden) return;
  if (!map.queryRenderedFeatures(e.point, { layers: ['pt', 'cl'].filter(id => map.getLayer(id)) }).length) hidePeek();
});

let askedGeo = false;
function locate(quiet) {
  if (!navigator.geolocation) return;
  askedGeo = true;
  navigator.geolocation.getCurrentPosition(p => {
    me = [p.coords.latitude, p.coords.longitude];
    if (meMarker) meMarker.remove();
    meMarker = new maplibregl.Marker({ element: pin('me', '<i></i>') }).setLngLat([me[1], me[0]]).addTo(map);
    if (quiet !== true) map.easeTo({ center: [me[1], me[0]], zoom: 15, padding: mapPadding() });
    renderList();
  }, () => { if (quiet === true) return; $('count').insertAdjacentHTML('afterbegin', '<span class="warn">Нет доступа к геолокации. </span>'); }, { enableHighAccuracy: true, timeout: 10000 });
}
$('locate').onclick = locate;
// При первом поиске спрашиваем геолокацию, чтобы показывать сначала ближайшие места
$('q').addEventListener('focus', () => { if (!me && !askedGeo) locate(true); });

let qT;
$('q').addEventListener('input', () => { clearTimeout(qT); qT = setTimeout(() => { listLimit = 150; refreshMap(); renderList(); }, 200); });
$('fType').onchange = () => { refreshMap(); renderList(); };
$('fSort').onchange = renderList;
$('fBounds').onchange = renderList;
$('fBand').addEventListener('click', e => {
  const b = e.target.dataset.b; if (b == null) return;
  band = +b; $('fBand').querySelectorAll('button').forEach(x => x.classList.toggle('on', x === e.target));
  refreshMap(); renderList();
});
$('more').onclick = () => { listLimit += 300; renderList(); };
let mvT;
map.on('moveend', () => { clearTimeout(mvT); mvT = setTimeout(() => { if (view === 'list' && $('fBounds').checked) renderList(); }, 150); });

function fromHash() {
  const id = decodeURIComponent(location.hash.slice(1));
  if (id && byId.has(id)) { if (isPhone()) { setTab('map'); showPeek(byId.get(id)); } else openDetail(byId.get(id), true); }
}
addEventListener('hashchange', fromHash);

// ---------- Старт ----------
(async () => {
  try { await load(); } catch (e) {
    $('loading').innerHTML = `<div class="box"><b>Не удалось загрузить данные</b><small>${esc(e.message)}</small></div>`; return;
  }
  rescore();
  buildMarkers();
  setView('list');
  if (isPhone()) setTab('map');
  renderList();
  fromHash();
})();
}
