/**
 * Skor tablosu istemcisi.
 *
 * Kimlik dogrulamasi sunucuda yapiliyor: erisim jetonunu gonderiyoruz, sunucu
 * Spotify'a sorup gercek kullanici adini ogreniyor ve jetonu saklamiyor.
 * Boylece kimse baskasinin adiyla skor gonderemiyor.
 */

import * as auth from './spotifyAuth.js';
import { settings } from '../config.js';
import * as store from '../lib/store.js';

export async function submitRun(summary) {
  if (!settings().leaderboardOptIn) return { skipped: 'opt-out' };
  if (!auth.isConnected()) return { skipped: 'no-spotify' };

  let token;
  try { token = await auth.getToken(); } catch { return { skipped: 'no-token' }; }

  const payload = {
    score: summary.total,
    played: summary.played,
    solved: summary.solved,
    listenMs: summary.listenMs,
    elapsedMs: summary.elapsedMs,
    pool: summary.poolName,
    clipStart: summary.clipStart,
    firstClipMs: (summary.stages && summary.stages[0]) || 100,
  };

  try {
    const r = await fetch('/api/score', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token, run: payload }),
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) return { error: data.error || ('HTTP ' + r.status) };
    return data;
  } catch (err) {
    return { error: String(err.message || err) };
  }
}

export async function fetchBoard(scope = 'all') {
  const profile = store.get('spotify:profile', null);
  const uid = profile && profile.id ? `&uid=${encodeURIComponent(profile.id)}` : '';
  try {
    const r = await fetch(`/api/leaderboard?scope=${encodeURIComponent(scope)}${uid}`);
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return await r.json();
  } catch (err) {
    return { error: String(err.message || err), entries: [] };
  }
}
