/** Istatistikler, seriler ve toplam puan. */

import * as store from '../lib/store.js';

const KEY = 'stats';

const EMPTY = {
  played: 0, wins: 0, streak: 0, best: 0, dist: {}, fails: 0,
  score: 0,          // tum zamanlarin toplam puani
  bestRun: 0,        // en yuksek tek run puani
  runs: 0,
};

export function read() {
  const s = store.get(KEY, null);
  if (!s) return { ...EMPTY, dist: {} };
  return { ...EMPTY, ...s, dist: { ...(s.dist || {}) } };
}

function write(s) {
  store.set(KEY, s);
  window.dispatchEvent(new CustomEvent('musicmyn:stats'));
  return s;
}

/**
 * @param {boolean} won
 * @param {number} attempt  kacinci asamada bildi (1 tabanli); kaybettiyse 0
 * @param {number} score    turdan kazanilan puan
 */
export function record(won, attempt, score = 0) {
  const s = read();
  s.played += 1;
  s.score += Math.max(0, Math.round(score));
  if (won) {
    s.wins += 1;
    s.streak += 1;
    if (s.streak > s.best) s.best = s.streak;
    const k = String(attempt);
    s.dist[k] = (s.dist[k] || 0) + 1;
  } else {
    s.streak = 0;
    s.fails += 1;
  }
  return write(s);
}

/** Run bittiginde cagrilir: ikramiyeleri ve en iyi run'i kaydeder. */
export function recordRun(runTotal, bonusTotal) {
  const s = read();
  s.runs += 1;
  s.score += Math.max(0, Math.round(bonusTotal || 0));
  if (runTotal > s.bestRun) s.bestRun = Math.round(runTotal);
  return write(s);
}

export function reset() {
  return write({ ...EMPTY, dist: {} });
}

export function winRate(s) {
  if (!s.played) return 0;
  return Math.round((s.wins / s.played) * 100);
}
