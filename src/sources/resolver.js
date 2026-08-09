/**
 * Bir sarkiyi calinabilir bir 30sn onizlemeye baglar.
 *
 * Neden gerekli: Spotify 2024 sonunda yeni uygulamalar icin `preview_url`
 * alanini bosaltti. Premium yoksa (ya da Web Playback SDK bir sebeple
 * calismazsa) sesi baska yerden bulmak zorundayiz. iTunes Search API ucretsiz,
 * anahtarsiz ve 30sn m4a onizleme donuyor; Deezer ikinci sans.
 *
 * Eslestirme yanlis sarkiyi caldirirsa oyun bozulur, o yuzden esik yuksek
 * tutuldu: sadece baslik + sanatci + sure birlikte tuttugunda kabul ediyoruz.
 */

import { similarity, fold, cleanTitle } from '../lib/text.js';
import { settings } from '../config.js';
import * as store from '../lib/store.js';

const MEM = new Map();
const CACHE_PREFIX = 'cache:prev:';
const NEGATIVE_TTL = 1000 * 60 * 60 * 24 * 3;   // basarisiz aramalari 3 gun sonra tekrar dene

// "onbellekte yok" ile "onbellekte null sonuc var" ayrimi icin ayri bir isaret.
// (store.get'e undefined gecmek varsayilan parametreyi tetikler, o yuzden guvenilmez.)
const MISSING = Symbol('missing');

function cacheKey(track) {
  if (track.isrc) return 'isrc:' + track.isrc;
  if (track.id && track.source === 'spotify') return 'sp:' + track.id;
  return 'q:' + fold(cleanTitle(track.title)) + '|' + fold((track.artists && track.artists[0]) || track.artist || '');
}

function readCache(key) {
  if (MEM.has(key)) return MEM.get(key);
  const hit = store.get(CACHE_PREFIX + key, null);
  if (hit === null) return MISSING;
  if (hit.miss && Date.now() - hit.at > NEGATIVE_TTL) return MISSING;
  MEM.set(key, hit);
  return hit;
}

function writeCache(key, value) {
  MEM.set(key, value);
  store.set(CACHE_PREFIX + key, value);
}

async function getJson(url) {
  try {
    const r = await fetch(url);
    if (!r.ok) return null;
    return await r.json();
  } catch {
    return null;
  }
}

/** Aday ile hedef arasindaki uyum puani (0..1). */
function matchScore(target, cand) {
  const tTitle = cleanTitle(target.title);
  const cTitle = cleanTitle(cand.title || '');
  const titleSim = similarity(tTitle, cTitle);
  if (titleSim < 0.6) return 0;

  const tArtists = (target.artists && target.artists.length ? target.artists : [target.artist]).filter(Boolean);
  const cArtist = cand.artist || '';
  let artistSim = 0;
  for (const a of tArtists) {
    artistSim = Math.max(artistSim, similarity(a, cArtist));
    // "Sean Paul" adayin "Sia feat. Sean Paul" icinde geciyorsa da say.
    if (fold(cArtist).includes(fold(a)) && fold(a).length >= 3) artistSim = Math.max(artistSim, 0.9);
  }

  let durScore = 0.5;
  if (target.durationMs && cand.durationMs) {
    const diff = Math.abs(target.durationMs - cand.durationMs);
    durScore = diff < 2000 ? 1 : diff < 5000 ? 0.8 : diff < 12000 ? 0.5 : 0.1;
  }

  return titleSim * 0.55 + artistSim * 0.33 + durScore * 0.12;
}

function pickBest(target, candidates) {
  let best = null, bestScore = 0;
  for (const c of candidates) {
    if (!c.preview) continue;
    const s = matchScore(target, c);
    if (s > bestScore) { bestScore = s; best = c; }
  }
  // 0.78 esigi: pratikte yanlis sarki gecmesini engelliyor ama
  // "Remastered" / "feat." farklariyla gelen dogru eslesmeleri kaybetmiyor.
  return bestScore >= 0.78 ? { ...best, matchScore: bestScore } : null;
}

async function searchItunes(term, country) {
  const data = await getJson(`/api/itunes?term=${encodeURIComponent(term)}&limit=18&country=${encodeURIComponent(country)}`);
  return (data && data.results) || [];
}

async function searchDeezer(term) {
  const data = await getJson(`/api/deezer?q=${encodeURIComponent(term)}`);
  return (data && data.results) || [];
}

/**
 * @param {Object} track  {title, artists[], artist, durationMs, isrc}
 * @returns {Promise<{previewUrl:string, art?:string, via:string}|null>}
 */
export async function resolvePreview(track) {
  const key = cacheKey(track);
  const cached = readCache(key);
  if (cached !== MISSING) return cached && cached.miss ? null : cached;

  const title = cleanTitle(track.title);
  const artist = (track.artists && track.artists[0]) || track.artist || '';
  const country = settings().itunesCountry || 'TR';
  const altCountry = country === 'US' ? 'TR' : 'US';

  const attempts = [
    () => searchItunes(`${artist} ${title}`, country),
    () => searchItunes(`${artist} ${title}`, altCountry),
    () => searchItunes(title, country),
  ];

  for (const attempt of attempts) {
    const results = await attempt();
    const best = pickBest(track, results);
    if (best) {
      const value = { previewUrl: best.preview, art: best.art || null, via: 'itunes', matchScore: best.matchScore };
      writeCache(key, value);
      return value;
    }
  }

  // Deezer, ozellikle Turkce ve Avrupa katalogunda iTunes'un kacirdiklarini yakaliyor.
  for (const term of [`${artist} ${title}`, title]) {
    const best = pickBest(track, await searchDeezer(term));
    if (best) {
      const value = { previewUrl: best.preview, art: best.art || null, via: 'deezer', matchScore: best.matchScore };
      writeCache(key, value);
      return value;
    }
  }

  writeCache(key, { miss: true, at: Date.now() });
  return null;
}

/**
 * Hazir paket sarkilarini calinabilir hale getirir; ayrica kapak ve sure
 * gibi eksik alanlari onizleme kaynagindan tamamlar.
 */
export async function enrichPackTrack(track) {
  const res = await resolvePreview(track);
  if (!res) return null;
  return { ...track, previewUrl: res.previewUrl, art: track.art || res.art || null, resolvedVia: res.via };
}

export function clearPreviewCache() {
  MEM.clear();
  store.purgePrefix(CACHE_PREFIX);
}
