// Часы работы, телефон и сайт из OpenStreetMap (Overpass API), с кэшем в localStorage.
(function () {
  const ENDPOINTS = ['https://overpass-api.de/api/interpreter', 'https://overpass.private.coffee/api/interpreter', 'https://overpass.kumi.systems/api/interpreter'];
  const DAYS = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'];
  const DAYS_RU = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];
  const KEY = 'cleanla.hours.v1';
  const TTL = 14 * 864e5;

  function cache() { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch { return {}; } }
  function save(c) { try { localStorage.setItem(KEY, JSON.stringify(c)); } catch {} }

  const norm = s => (s || '').toUpperCase().normalize('NFKD').replace(/[^A-Z0-9 ]/g, ' ')
    .replace(/\b(THE|RESTAURANT|CAFE|INC|LLC|CORP|CO|AND|OF|LOS ANGELES|LA|#\d+)\b/g, ' ')
    .replace(/\s+/g, ' ').trim();

  function similarity(a, b) {
    a = norm(a); b = norm(b);
    if (!a || !b) return 0;
    if (a === b) return 1;
    if (a.includes(b) || b.includes(a)) return 0.85;
    const A = new Set(a.split(' ')), B = new Set(b.split(' '));
    let inter = 0; A.forEach(t => B.has(t) && inter++);
    return inter / Math.max(A.size, B.size);
  }

  // Запросы по одному (публичные серверы Overpass ограничивают параллельные), с повторами
  let chain = Promise.resolve();
  function overpass(q) {
    const run = async () => {
      let err;
      for (let round = 0; round < 2; round++) {
        for (const url of ENDPOINTS) {
          try {
            const r = await fetch(url, { method: 'POST', body: 'data=' + encodeURIComponent(q),
              headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
            if (r.ok) return await r.json();
            err = new Error('HTTP ' + r.status);
          } catch (e) { err = e; }
        }
        await new Promise(r => setTimeout(r, 1500));
      }
      throw err;
    };
    const p = chain.then(run, run);
    chain = p.catch(() => {});
    return p;
  }

  async function lookup(f) {
    const [id, name, , , , lat, lng] = f;
    const c = cache();
    if (c[id] && Date.now() - c[id].t < TTL) return c[id].d;
    const q = `[out:json][timeout:20];nwr(around:90,${lat},${lng})[name];out tags center 60;`;
    const j = await overpass(q);
    let best = null, bestS = 0;
    for (const el of j.elements || []) {
      const t = el.tags || {};
      if (!(t.amenity || t.shop || t.cuisine)) continue;
      const s = Math.max(similarity(name, t.name), similarity(name, t.brand), similarity(name, t['name:en']));
      if (s > bestS) { bestS = s; best = t; }
    }
    const d = best && bestS >= 0.5 ? {
      name: best.name, hours: best.opening_hours || null, phone: best.phone || best['contact:phone'] || null,
      web: best.website || best['contact:website'] || null, cuisine: best.cuisine || null, match: bestS,
    } : null;
    c[id] = { t: Date.now(), d }; save(c);
    return d;
  }

  // Упрощённый разбор opening_hours: "Mo-Fr 11:00-22:00; Sa,Su 10:00-23:00", "24/7", "off"
  function parse(oh) {
    if (!oh) return null;
    if (oh.trim() === '24/7') return DAYS.map(() => [[0, 1440]]);
    const week = DAYS.map(() => null);
    for (let rule of oh.split(';')) {
      rule = rule.trim();
      if (!rule) continue;
      if (/PH|SH|week|\[|"/.test(rule)) { if (/^PH/.test(rule)) continue; }
      const m = rule.match(/^((?:(?:Mo|Tu|We|Th|Fr|Sa|Su)(?:-(?:Mo|Tu|We|Th|Fr|Sa|Su))?,?)+)?\s*(.*)$/);
      if (!m) return null;
      const dayPart = m[1] || 'Mo-Su';
      const timePart = (m[2] || '').trim();
      const days = new Set();
      for (const seg of dayPart.split(',').filter(Boolean)) {
        const [a, b] = seg.split('-');
        const ia = DAYS.indexOf(a), ib = b ? DAYS.indexOf(b) : ia;
        if (ia < 0 || ib < 0) return null;
        for (let i = ia; ; i = (i + 1) % 7) { days.add(i); if (i === ib) break; }
      }
      let spans = [];
      if (/^(off|closed)$/i.test(timePart)) spans = [];
      else {
        for (const t of timePart.split(',')) {
          const tm = t.trim().match(/^(\d{1,2}):(\d{2})-(\d{1,2}):(\d{2})\+?$/);
          if (!tm) return null;
          const s = +tm[1] * 60 + +tm[2]; let e = +tm[3] * 60 + +tm[4];
          if (e <= s) e += 1440;
          spans.push([s, e]);
        }
      }
      days.forEach(d => { week[d] = spans; });
    }
    return week;
  }

  const fmt = m => { m %= 1440; return String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0'); };

  function laNow() {
    const p = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', weekday: 'short', hour: 'numeric', minute: 'numeric', hourCycle: 'h23' })
      .formatToParts(new Date());
    const g = t => p.find(x => x.type === t)?.value;
    const wd = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(g('weekday'));
    return { day: wd, min: +g('hour') * 60 + +g('minute') };
  }

  function status(week) {
    if (!week) return null;
    const { day, min } = laNow();
    const prev = (day + 6) % 7;
    for (const [s, e] of week[prev] || []) if (e > 1440 && min < e - 1440) return { open: true, until: fmt(e) };
    for (const [s, e] of week[day] || []) if (min >= s && min < e) return { open: true, until: fmt(e) };
    for (const [s] of week[day] || []) if (s > min) return { open: false, next: 'сегодня в ' + fmt(s) };
    for (let i = 1; i <= 7; i++) {
      const d = (day + i) % 7;
      if (week[d] && week[d].length) return { open: false, next: (i === 1 ? 'завтра' : DAYS_RU[d]) + ' в ' + fmt(week[d][0][0]) };
    }
    return { open: false };
  }

  function rows(week) {
    return week ? week.map((sp, i) => [DAYS_RU[i], sp == null ? '—' : sp.length ? sp.map(([s, e]) => fmt(s) + '–' + fmt(e)).join(', ') : 'выходной']) : null;
  }

  window.Hours = { lookup, parse, status, rows, laNow };
})();
