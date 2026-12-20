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
  D.f.forEach((f, i) => { byId.set(f[0], i); f.kind = kindOf(D.types[f[7]]); f.hay = (f[1] + ' ' + f[2] + ' ' + f[3] + ' ' + f[4]).toUpperCase(); });
  const src = D.meta.sources[0];
  $('dataInfo').textContent = `${D.f.length.toLocaleString('ru-RU')} мест · проверки до ${new Date(D.meta.to).toLocaleDateString('ru-RU', { month: 'long', year: 'numeric' })}`;
  $('dataInfo').title = `Источник: LA County Public Health, ${src.title} (обновлено ${src.modified}). Сборка ${D.meta.built}.`;
  $('loading').remove();
}

function rescore() {
  R = D.f.map(f => score(S, D.codes, f, today));
}

// ---------- Карта ----------
const map = L.map('map', { zoomControl: false, preferCanvas: true, attributionControl: false }).setView([34.05, -118.30], 12);
L.control.zoom({ position: 'topright' }).addTo(map);
L.control.attribution({ position: 'bottomright', prefix: false }).addTo(map);
// Одна подложка; приглушённый «эппловский» вид и тёмная тема делаются CSS-фильтром (.tiles)
L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}', {
  maxZoom: 19, className: 'tiles',
  attribution: '© Esri, HERE, Garmin, OpenStreetMap · LA County Public Health',
}).addTo(map);
const renderer = L.canvas({ padding: 0.5 });
let cluster = null;
const favLayer = L.layerGroup().addTo(map);
let meMarker = null, selMarker = null;
let markers = [];

function clusterIcon(c) {
  const ch = c.getAllChildMarkers();
  let sum = 0, n = 0, bad = 0;
  for (const m of ch) { const r = R[m.options.idx]; if (r.s != null) { sum += r.s; n++; if (r.band === 4) bad++; } }
  const avg = n ? sum / n : 0;
  const k = avg >= S.safe ? 1 : avg >= S.ok ? 2 : avg >= S.caution ? 3 : 4;
  const size = ch.length < 10 ? 34 : ch.length < 100 ? 40 : ch.length < 1000 ? 48 : 56;
  return L.divIcon({
    html: `<div style="background:${bandOf(k).color}">${ch.length}${bad ? `<i>${bad}</i>` : ''}</div>`,
    className: 'cl', iconSize: [size, size],
  });
}

function buildMarkers() {
  if (cluster) map.removeLayer(cluster);
  cluster = L.markerClusterGroup({ chunkedLoading: true, disableClusteringAtZoom: 17, maxClusterRadius: 55,
    spiderfyOnMaxZoom: false, showCoverageOnHover: false, iconCreateFunction: clusterIcon });
  markers = D.f.map((f, i) => {
    const m = L.circleMarker([f[5], f[6]], { renderer, radius: 7, weight: 2, color: '#fff', fillOpacity: 0.95,
      fillColor: bandOf(R[i].band).color, idx: i });
    m.on('click', () => openDetail(i));
    m.bindTooltip(() => `${esc(title(f[1]))} · ${R[i].s ?? '—'}`, { direction: 'top', offset: [0, -6] });
    return m;
  });
  map.addLayer(cluster);
  refreshMap();
}

function passes(i) {
  const f = D.f[i], r = R[i];
  const type = $('fType').value;
  if (type !== 'all' && f.kind !== type) return false;
  if (band === 1 && r.band !== 1) return false;
  if (band === 2 && !(r.band === 1 || r.band === 2)) return false;
  if (band === 4 && r.band !== 4) return false;
  const q = $('q').value.trim().toUpperCase();
  if (q && !q.split(/\s+/).every(t => f.hay.includes(t))) return false;
  return true;
}

function refreshMap() {
  cluster.clearLayers();
  const keep = [];
  for (let i = 0; i < markers.length; i++) {
    if (passes(i)) { markers[i].setStyle({ fillColor: bandOf(R[i].band).color }); keep.push(markers[i]); }
  }
  cluster.addLayers(keep);
  drawFavs();
}

function drawFavs() {
  favLayer.clearLayers();
  for (const id of favs) {
    const i = byId.get(id); if (i == null) continue;
    const f = D.f[i], r = R[i];
    L.marker([f[5], f[6]], { zIndexOffset: 1000, icon: L.divIcon({ className: 'favpin',
      html: `<div style="--c:${bandOf(r.band).color}"><span>${r.s ?? '—'}</span><em>★</em></div>`, iconSize: [56, 28], iconAnchor: [28, 14] }) })
      .on('click', () => openDetail(i))
      .bindTooltip(esc(title(f[1])), { direction: 'top', offset: [0, -14] })
      .addTo(favLayer);
  }
  $('favCount').textContent = favs.size ? favs.size : '';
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
  const bounds = $('fBounds').checked ? map.getBounds().pad(0.05) : null;
  let idx = [];
  for (let i = 0; i < D.f.length; i++) {
    if (!passes(i)) continue;
    if (bounds && !bounds.contains([D.f[i][5], D.f[i][6]])) continue;
    idx.push(i);
  }
  const sort = $('fSort').value;
  if (sort === 'dist' && !me) { locate(); }
  const cmp = {
    safe: (a, b) => (R[b].s ?? -1) - (R[a].s ?? -1),
    unsafe: (a, b) => (R[a].s ?? 999) - (R[b].s ?? 999),
    dist: me ? (a, b) => dist(me, [D.f[a][5], D.f[a][6]]) - dist(me, [D.f[b][5], D.f[b][6]]) : null,
    recent: (a, b) => D.f[b][9][0][0] - D.f[a][9][0][0],
    name: (a, b) => D.f[a][1].localeCompare(D.f[b][1]),
  }[sort];
  if (cmp) idx.sort(cmp);
  const counts = [0, 0, 0, 0, 0];
  idx.forEach(i => counts[R[i].band]++);
  $('count').innerHTML = `<b>${idx.length.toLocaleString('ru-RU')}</b> мест` +
    BANDS.map(b => `<span><i style="background:${b.color}"></i>${counts[b.k]}</span>`).join('');
  $('list').innerHTML = idx.slice(0, listLimit).map(item).join('') ||
    `<li class="empty">Ничего не найдено. ${bounds ? 'Попробуйте снять «Только видимые на карте» или отдалить карту.' : ''}</li>`;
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

function inspHtml(ins, k) {
  const s = inspScore(S, D.codes, ins);
  const vs = ins[4].map(v => ({ c: D.codes[v >> 4], p: v & 15 }))
    .sort((a, b) => (b.c[2] === 'closure') - (a.c[2] === 'closure') || b.p - a.p);
  return `<details class="insp" ${k < 2 ? 'open' : ''}>
    <summary><b>${fmtDate(ins[0])}</b><span class="sc" style="background:${bandOf(bandK(s)).color}">${s}</span>
      <small>${ins[3] ? 'По запросу владельца' : 'Плановая'} · округ ${ins[1] ?? '—'} ${esc(ins[2])} · ${vs.length ? vs.length + ' нар.' : 'без нарушений'}</small></summary>
    ${vs.length ? `<ul class="vio">${vs.map(({ c, p }) => `<li><span class="pts p${Math.min(p, 11)}" title="Баллы округа">${c[2] === 'closure' ? '⛔' : c[2] === 'impound' ? '!' : '−' + p}</span>
      <div><b>${esc(c[3] || CATS[c[2]]?.ru)}</b><small>${esc(CATS[c[2]]?.ru || '')} · ${esc(c[0])} · ${esc(c[1].toLowerCase())}</small></div></li>`).join('')}</ul>` : ''}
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

function focusMap(f) {
  const z = Math.max(map.getZoom(), 17);
  map.setView([f[5], f[6]], z, { animate: false });
  if (isPhone()) {
    const sheetTop = document.body.dataset.snap === 'peek' ? innerHeight - 150 : innerHeight * 0.48;
    map.panBy([0, (innerHeight - sheetTop) / 2], { animate: false });
  } else {
    map.panBy([-(($('side').offsetWidth + 12) / 2), 0], { animate: false });
  }
}

function openDetail(i, noHash) {
  const f = D.f[i], r = R[i], b = bandOf(r.band), last = f[9][0];
  current = i;
  if (!noHash && location.hash !== '#' + f[0]) history.replaceState(null, '', '#' + f[0]);
  const offAvg = Math.round(f[9].reduce((a, x) => a + (x[1] || 0), 0) / f[9].length);
  const totalV = f[9].reduce((a, x) => a + x[4].length, 0);
  const reasons = [...r.reasons.filter(x => x.cap), ...r.reasons.filter(x => x.p)];
  $('v-detail').innerHTML = `
    <div class="dnav"><button class="back" id="back">${ico('back')}${{ list: 'Места', fav: 'Избранное', settings: 'Строгость' }[lastListView]}</button>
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
      <a class="btn" href="${applePlace(f)}" target="_blank" rel="noopener">${ico('map')}Apple Карты</a>
      <a class="btn" href="${googlePlace(f)}" target="_blank" rel="noopener">${ico('globe')}Google</a>
    </div>
    <div class="facts">
      <div><small>Проверок за 3 года</small><b>${f[9].length}</b></div>
      <div><small>Средний балл округа</small><b>${offAvg}</b></div>
      <div><small>Всего нарушений</small><b>${totalV}</b></div>
      <div><small>Владелец</small><b class="sm">${esc(title(f[8]))}</b></div>
    </div>
    <h4 class="sect">Часы и контакты</h4>
    <div id="hours" class="card"><p class="muted">Ищу в OpenStreetMap…</p></div>
    <h4 class="sect">На что жаловались инспекторы</h4>
    ${catBars(f)}
    <h4 class="sect">История проверок</h4>
    ${f[9].map(inspHtml).join('')}
    <p class="src">Источник: LA County Public Health, Environmental Health. ID ${esc(f[0])}. Pasadena, Long Beach и Vernon проверяют собственные департаменты, их здесь нет.</p>`;
  $('back').onclick = closeDetail;
  setView('detail');
  $('views').scrollTop = 0;
  if (isPhone() && document.body.dataset.snap === 'peek') setSnap('half');
  requestAnimationFrame(() => requestAnimationFrame(() => {
    const pr = document.querySelector('.ring .pr'); if (pr) pr.style.strokeDashoffset = pr.dataset.off;
  }));
  focusMap(f);
  if (selMarker) selMarker.remove();
  selMarker = L.marker([f[5], f[6]], { zIndexOffset: 2000, interactive: false, icon: L.divIcon({ className: 'sel',
    html: `<div style="--c:${b.color}"><b>${r.s ?? '—'}</b></div>`, iconSize: [44, 50], iconAnchor: [22, 52] }) }).addTo(map);
  loadHours(f);
}

async function loadHours(f) {
  const el = $('hours');
  try {
    const h = await Hours.lookup(f);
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
      <p class="muted tiny">Данные OpenStreetMap («${esc(h.name)}»). Перед поездкой сверьте в Apple Картах.</p>`;
  } catch (e) {
    el.innerHTML = `<p class="muted">Сервер OpenStreetMap не ответил. <a href="#" id="retryH">Повторить</a> или посмотрите в <a href="${applePlace(f)}" target="_blank" rel="noopener">Apple Картах</a>.</p>`;
    $('retryH').onclick = ev => { ev.preventDefault(); el.innerHTML = '<p class="muted">Ищу…</p>'; loadHours(f); };
  }
}

function closeDetail() {
  current = null;
  if (selMarker) { selMarker.remove(); selMarker = null; }
  history.replaceState(null, '', location.pathname);
  setView(lastListView);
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

function renderSettings() {
  $('presets').innerHTML = Object.entries(PRESETS).map(([k, p]) => `<button data-p="${k}" class="${S.preset === k ? 'on' : ''}">${p.ru}</button>`).join('') +
    (S.preset === 'custom' ? '<button class="on" disabled>Свои</button>' : '');
  $('settingsForm').innerHTML = FIELDS.map(([h, fs]) => `<fieldset><legend>${h}</legend><div class="fs">${fs.map(([p, l, mn, mx, st]) => `
    <label class="sl"><span>${l}</span><output>${getP(p)}</output><input type="range" id="s-${p}" data-p="${p}" min="${mn}" max="${mx}" step="${st}" value="${getP(p)}"></label>`).join('')}
    ${h.startsWith('Повторы') ? `<label class="sl"><span>Вредители: где искать</span><select id="s-verminScope" data-p="verminScope">
      <option value="last" ${S.verminScope === 'last' ? 'selected' : ''}>только в последней проверке</option>
      <option value="any" ${S.verminScope === 'any' ? 'selected' : ''}>в любой учтённой</option></select></label>` : ''}
  </div></fieldset>`).join('');
}

let rescoreT;
function settingsChanged() {
  LS.set('cleanla.settings', S);
  clearTimeout(rescoreT);
  rescoreT = setTimeout(() => { rescore(); refreshMap(); renderList(); }, 250);
}

$('presets').addEventListener('click', e => {
  const k = e.target.dataset.p; if (!k) return;
  S = { ...clone(PRESETS[k]), preset: k };
  renderSettings(); settingsChanged();
});
$('settingsForm').addEventListener('input', e => {
  const p = e.target.dataset.p; if (!p) return;
  setP(p, e.target.type === 'range' ? +e.target.value : e.target.value);
  const out = e.target.parentElement.querySelector('output'); if (out) out.textContent = e.target.value;
  if (S.preset !== 'custom') { S.preset = 'custom'; $('presets').querySelectorAll('button').forEach(b => b.classList.remove('on')); }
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
  if (v === 'fav') renderFavs();
  if (v === 'settings') renderSettings();
}
$('tabs').addEventListener('click', e => {
  const v = e.target.closest('button')?.dataset.view; if (!v) return;
  if (current != null) closeDetail();
  setView(v); $('views').scrollTop = 0;
  if (isPhone() && document.body.dataset.snap === 'peek') setSnap('half');
});

// ---------- Шторка на телефоне (как в Apple Картах) ----------
function setSnap(s) { document.body.dataset.snap = s; }
{
  const side = $('side');
  let y0 = null, t0 = 0, base = 0, moved = false;
  const snapY = s => { const h = side.offsetHeight; return s === 'full' ? 0 : s === 'half' ? h - innerHeight * 0.52 : h - 150; };
  const down = e => {
    if (!isPhone() || e.target.closest('input,select,button:not(.grab)')) return;
    y0 = e.clientY; t0 = performance.now(); base = snapY(document.body.dataset.snap); moved = false;
    side.classList.add('drag'); side.setPointerCapture?.(e.pointerId);
  };
  const move = e => {
    if (y0 == null) return;
    const dy = e.clientY - y0; if (Math.abs(dy) > 4) moved = true;
    side.style.transform = `translateY(${Math.max(0, base + dy)}px)`;
  };
  const up = e => {
    if (y0 == null) return;
    const dy = e.clientY - y0, v = dy / Math.max(1, performance.now() - t0);
    const pos = base + dy; y0 = null;
    side.classList.remove('drag'); side.style.transform = '';
    if (!moved) { setSnap(document.body.dataset.snap === 'peek' ? 'half' : document.body.dataset.snap === 'half' ? 'full' : 'half'); return; }
    const order = ['full', 'half', 'peek'];
    let s;
    if (Math.abs(v) > 0.5) { const i = order.indexOf(document.body.dataset.snap); s = order[Math.max(0, Math.min(2, i + (v > 0 ? 1 : -1)))]; }
    else s = order.reduce((a, b) => Math.abs(snapY(b) - pos) < Math.abs(snapY(a) - pos) ? b : a);
    setSnap(s);
  };
  for (const el of [$('grab'), $('head')]) { el.addEventListener('pointerdown', down); }
  side.addEventListener('pointermove', move);
  side.addEventListener('pointerup', up);
  side.addEventListener('pointercancel', up);
  $('q').addEventListener('focus', () => { if (isPhone()) setSnap('full'); });
  map.on('dragstart', () => { if (isPhone() && document.body.dataset.snap !== 'peek') setSnap('peek'); });
}

document.addEventListener('click', e => {
  const fb = e.target.closest('[data-fav]');
  if (fb) { e.stopPropagation(); toggleFav(fb.dataset.fav); return; }
  const li = e.target.closest('li[data-i]');
  if (li) openDetail(+li.dataset.i);
});

function locate() {
  if (!navigator.geolocation) return;
  navigator.geolocation.getCurrentPosition(p => {
    me = [p.coords.latitude, p.coords.longitude];
    if (meMarker) meMarker.remove();
    meMarker = L.circleMarker(me, { radius: 8, color: '#fff', weight: 3, fillColor: '#1e88e5', fillOpacity: 1 }).addTo(map);
    map.setView(me, 15); if (isPhone()) setSnap('half');
    renderList();
  }, () => { $('count').insertAdjacentHTML('afterbegin', '<span class="warn">Нет доступа к геолокации. </span>'); }, { enableHighAccuracy: true, timeout: 10000 });
}
$('locate').onclick = locate;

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
  if (id && byId.has(id)) openDetail(byId.get(id), true);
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
  renderList();
  fromHash();
})();
}
