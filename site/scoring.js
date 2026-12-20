// Строгий индекс безопасности 0–100 по истории санитарных проверок.
// Данные нарушения: v = codeIndex*16 + points (баллы округа).
(function () {
  const CATS = {
    closure:  { ru: 'Закрытие / приостановка', color: '#7a0019', crit: true },
    impound:  { ru: 'Изъятие продуктов', color: '#b3001b', crit: true },
    multi:    { ru: 'Множество серьёзных', color: '#c2185b', crit: true },
    vermin:   { ru: 'Вредители', color: '#d84315', crit: true },
    water:    { ru: 'Вода и канализация', color: '#0277bd', crit: true },
    temp:     { ru: 'Температура еды', color: '#ef6c00', crit: true },
    hygiene:  { ru: 'Гигиена персонала', color: '#8e24aa', crit: true },
    contam:   { ru: 'Загрязнение еды', color: '#c62828', crit: true },
    knowledge:{ ru: 'Знания и контроль', color: '#5d4037', crit: false },
    clean:    { ru: 'Чистота и оборудование', color: '#546e7a', crit: false },
    admin:    { ru: 'Документы и прочее', color: '#90a4ae', crit: false },
    other:    { ru: 'Прочее', color: '#90a4ae', crit: false },
  };

  const BANDS = [
    { k: 1, ru: 'Безопасно', color: '#28b44f' },
    { k: 2, ru: 'Приемлемо', color: '#8cb81f' },
    { k: 3, ru: 'С осторожностью', color: '#ff9500' },
    { k: 4, ru: 'Избегать', color: '#ff3b30' },
  ];

  const MULT_KEYS = ['vermin', 'hygiene', 'temp', 'contam', 'water', 'knowledge', 'clean', 'admin'];

  const PRESETS = {
    standard: {
      ru: 'Как у округа', n: 1, decay: 0.5,
      w1: 1, w2: 2, w3: 3, w4: 4, w11: 11, wClosure: 15, wImpound: 0,
      mult: { vermin: 1, hygiene: 1, temp: 1, contam: 1, water: 1, knowledge: 1, clean: 1, admin: 1 },
      repeat: 0, capClosure: 100, capVermin: 100, verminScope: 'last', capMajor: 100, capGrade: 100,
      closureMonths: 12, staleMonths: 18, stalePenalty: 0, safe: 90, ok: 80, caution: 70,
    },
    strict: {
      ru: 'Строгий', n: 3, decay: 0.5,
      w1: 1.5, w2: 4, w3: 8, w4: 10, w11: 35, wClosure: 40, wImpound: 15,
      mult: { vermin: 2, hygiene: 1.5, temp: 1.4, contam: 1.4, water: 1.5, knowledge: 1, clean: 1, admin: 0.5 },
      repeat: 6, capClosure: 35, capVermin: 55, verminScope: 'last', capMajor: 75, capGrade: 70,
      closureMonths: 18, staleMonths: 12, stalePenalty: 5, safe: 90, ok: 78, caution: 60,
    },
    paranoid: {
      ru: 'Параноик', n: 4, decay: 0.7,
      w1: 2, w2: 6, w3: 12, w4: 15, w11: 50, wClosure: 60, wImpound: 25,
      mult: { vermin: 3, hygiene: 2, temp: 2, contam: 2, water: 2, knowledge: 1.2, clean: 1, admin: 0.5 },
      repeat: 10, capClosure: 25, capVermin: 45, verminScope: 'any', capMajor: 65, capGrade: 60,
      closureMonths: 36, staleMonths: 9, stalePenalty: 8, safe: 92, ok: 82, caution: 65,
    },
  };

  function clone(o) { return JSON.parse(JSON.stringify(o)); }

  function vioWeight(S, cat, pts) {
    if (cat === 'closure') return S.wClosure;
    if (cat === 'impound') return S.wImpound;
    let base;
    switch (pts) {
      case 0: return 0;
      case 1: base = S.w1; break;
      case 2: base = S.w2; break;
      case 3: base = S.w3; break;
      case 4: base = S.w4; break;
      case 11: base = S.w11; break;
      default: base = pts * S.w1;
    }
    return base * (S.mult[cat] ?? 1);
  }

  // Индекс одной проверки (используется и в карточке)
  function inspScore(S, codes, insp) {
    let pen = 0;
    for (const v of insp[4]) pen += vioWeight(S, codes[v >> 4][2], v & 15);
    return Math.max(0, Math.round(100 - pen));
  }

  // f = [id,name,addr,city,zip,lat,lng,type,owner,insp[]]; insp = [day,score,grade,ownerInit,viol[]]
  function score(S, codes, f, today) {
    const all = f[9];
    if (!all.length) return { s: null, band: 0, reasons: [] };
    const used = all.slice(0, Math.max(1, S.n));
    const reasons = [];
    let sum = 0, wsum = 0;
    const per = used.map((ins, i) => {
      const s = inspScore(S, codes, ins);
      const w = Math.pow(S.decay, i);
      sum += s * w; wsum += w;
      return s;
    });
    let s = sum / wsum;

    // Повторяющиеся критичные проблемы
    if (S.repeat > 0 && used.length > 1) {
      const cnt = {};
      for (const ins of used) {
        const seen = new Set();
        for (const v of ins[4]) {
          const cat = codes[v >> 4][2];
          if ((v & 15) >= 2 && CATS[cat]?.crit && !seen.has(cat)) { seen.add(cat); cnt[cat] = (cnt[cat] || 0) + 1; }
        }
      }
      for (const [cat, c] of Object.entries(cnt)) {
        if (c >= 2) {
          const p = S.repeat * (c - 1);
          s -= p;
          reasons.push({ t: `Повторяется: ${CATS[cat].ru.toLowerCase()} — в ${c} проверках из ${used.length}`, p: -p });
        }
      }
    }

    let cap = 100;
    const capTo = (c, text) => { if (c < 100) { reasons.push({ t: text, cap: c }); if (c < cap) cap = c; } };
    const latest = used[0];
    // Закрытие / угроза здоровью (11 баллов) за последние X месяцев
    const closureDays = S.closureMonths * 30.4;
    if (S.capClosure < 100) {
      const hit = all.find(ins => today - ins[0] <= closureDays && ins[4].some(v => {
        const cat = codes[v >> 4][2];
        return cat === 'closure' || (v & 15) === 11;
      }));
      if (hit) capTo(S.capClosure, `Закрытие или угроза здоровью за последние ${S.closureMonths} мес.`);
    }
    if (S.capVermin < 100) {
      const scope = S.verminScope === 'any' ? used : [latest];
      if (scope.some(ins => ins[4].some(v => codes[v >> 4][2] === 'vermin')))
        capTo(S.capVermin, S.verminScope === 'any' ? 'Вредители в одной из учтённых проверок' : 'Вредители в последней проверке');
    }
    if (S.capMajor < 100 && latest[4].some(v => (v & 15) >= 4 && codes[v >> 4][2] !== 'other'))
      capTo(S.capMajor, 'Серьёзное (4+ балла) нарушение в последней проверке');
    if (S.capGrade < 100 && used.some(ins => ins[2] === 'B' || ins[2] === 'C'))
      capTo(S.capGrade, 'Оценка B или C в учтённых проверках');

    const age = today - latest[0];
    const stale = age > S.staleMonths * 30.4;
    if (stale && S.stalePenalty) { s -= S.stalePenalty; reasons.push({ t: `Не проверяли больше ${S.staleMonths} мес.`, p: -S.stalePenalty }); }

    s = Math.max(0, Math.min(cap, Math.round(s)));
    const band = s >= S.safe ? 1 : s >= S.ok ? 2 : s >= S.caution ? 3 : 4;
    return { s, band, reasons, per, stale };
  }

  window.Scoring = { CATS, BANDS, PRESETS, MULT_KEYS, score, inspScore, vioWeight, clone };
})();
