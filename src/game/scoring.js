/**
 * Puanlama.
 *
 * Tasarim ilkesi: puan, "ne kadar az duyarak bildin"i olcmeli. Ama sadece
 * asamaya bakmak duz olurdu; gercekte oyuncunun becerisini belirleyen baska
 * seyler de var - sarkinin ne kadar bilindik oldugu, kac kere tekrar dinledigi,
 * kac yanlis tahmin yaptigi, ne kadar cabuk karar verdigi ve hangi zorlukta
 * oynadigi. Hepsi carpan olarak toplaniyor, boylece taban puan okunabilir
 * kaliyor ve her carpanin katkisi ekranda tek tek gosterilebiliyor.
 */

/** Asama tabani: her asamada ~%42 dusus. */
export function baseFor(stageIndex, stageCount) {
  const b = 1200 * Math.pow(0.58, stageIndex);
  // Merdiven kisaysa asamalar daha degerli; uzunsa daha yumusak dagilsin.
  const spread = stageCount <= 5 ? 1 : 5 / stageCount;
  return Math.round((b * (0.75 + 0.25 * spread)) / 5) * 5;
}

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

/** Merdiven zorlugu: ilk klip ne kadar kisaysa o kadar degerli. */
export function ladderMultiplier(stages) {
  const first = (stages && stages[0]) || 500;
  return clamp(1 + (500 - first) / 1200, 0.7, 1.5);
}

export const MODE_MULT = { start: 1.15, random: 1.08, hook: 1 };

/**
 * @param {Object} p
 * @param {number}  p.stageIndex     kacinci asamada bildi (0 tabanli)
 * @param {number[]}p.stages         merdiven
 * @param {boolean} p.solved
 * @param {number}  p.replays        bu turda klibi kac kez caldi
 * @param {number}  p.wrongGuesses
 * @param {number}  p.answerMs       asamanin ilk calisindan cevaba kadar gecen sure
 * @param {number}  p.popularity     0-100 (dusukse daha zor)
 * @param {string}  p.clipStart      start | hook | random
 * @param {number}  p.streak         BU turdan onceki dogru serisi
 * @returns {{total:number, base:number, parts:Array<{key:string,mult:number}>}}
 */
export function scoreRound(p) {
  if (!p.solved) return { total: 0, base: 0, parts: [] };

  const base = baseFor(p.stageIndex, p.stages.length);

  // Cabukluk: asama duyulduktan sonra ne kadar hizli karar verdin.
  // 12 saniyeden sonra bonus yok; aninda bilmek +%25.
  const speed = 1 + 0.25 * clamp((12000 - (p.answerMs || 12000)) / 12000, 0, 1);

  // Isabet: her yanlis tahmin puani tirpanlar (taban %70).
  const precision = clamp(1 - 0.07 * (p.wrongGuesses || 0), 0.7, 1);

  // Tekrar dinleme: ilk calis bedava, sonrakiler kucuk bedelli (taban %82).
  const replay = clamp(1 - 0.045 * Math.max(0, (p.replays || 1) - 1), 0.82, 1);

  // Zorluk: az bilinen sarkiyi bilmek daha degerli.
  const pop = typeof p.popularity === 'number' ? clamp(p.popularity, 0, 100) : 55;
  const difficulty = 1 + (100 - pop) / 250;

  const mode = MODE_MULT[p.clipStart] || 1;
  const ladder = ladderMultiplier(p.stages);

  // Seri: ust uste bilmek carpani buyutur, 2x'te doyar.
  const streak = clamp(1 + (p.streak || 0) * 0.08, 1, 2);

  const total = Math.round(base * speed * precision * replay * difficulty * mode * ladder * streak);

  return {
    total,
    base,
    parts: [
      { key: 'speed', mult: speed },
      { key: 'precision', mult: precision },
      { key: 'replay', mult: replay },
      { key: 'difficulty', mult: difficulty },
      { key: 'mode', mult: mode },
      { key: 'ladder', mult: ladder },
      { key: 'streak', mult: streak },
    ].filter((x) => Math.abs(x.mult - 1) > 0.005),
  };
}

/**
 * Run sonu ikramiyeleri.
 * @returns {{total:number, bonuses:Array<{key:string,value:number}>}}
 */
export function scoreRun(songScores, log, stages) {
  const raw = songScores.reduce((a, b) => a + b, 0);
  const played = log.length;
  const solved = log.filter((r) => r.won).length;
  const bonuses = [];
  let total = raw;

  if (played >= 3 && solved === played) {
    const v = Math.round(raw * 0.2);
    bonuses.push({ key: 'perfect', value: v });
    total += v;
  }
  if (played >= 3 && solved === played && log.every((r) => r.attempt === 1)) {
    const v = Math.round(raw * 0.3);
    bonuses.push({ key: 'flawless', value: v });
    total += v;
  }
  // Uzun run'lar orantili bir dayaniklilik ikramiyesi alsin.
  if (played >= 10) {
    const v = Math.round(raw * Math.min(0.15, played / 200));
    if (v > 0) { bonuses.push({ key: 'endurance', value: v }); total += v; }
  }
  return { total, raw, bonuses };
}

/* ------------------------------ rutbeler ------------------------------ */

export const RANKS = [
  { min: 0, tr: 'Dinleyici', en: 'Listener' },
  { min: 2500, tr: 'Meraklı', en: 'Enthusiast' },
  { min: 8000, tr: 'Koleksiyoner', en: 'Collector' },
  { min: 20000, tr: 'Plakçı', en: 'Crate Digger' },
  { min: 50000, tr: 'Küratör', en: 'Curator' },
  { min: 120000, tr: 'Maestro', en: 'Maestro' },
  { min: 300000, tr: 'Efsane', en: 'Legend' },
];

export function rankFor(totalScore) {
  let r = RANKS[0], next = null;
  for (let i = 0; i < RANKS.length; i++) {
    if (totalScore >= RANKS[i].min) { r = RANKS[i]; next = RANKS[i + 1] || null; }
  }
  const span = next ? next.min - r.min : 1;
  const progress = next ? clamp((totalScore - r.min) / span, 0, 1) : 1;
  return { rank: r, next, progress };
}

export function fmtScore(n) {
  return new Intl.NumberFormat('tr-TR').format(Math.round(n || 0));
}
