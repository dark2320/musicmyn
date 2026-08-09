/** localStorage sarmalayicisi + tohumlanabilir rastgelelik. */

const PREFIX = 'musicmyn:';

export function get(key, fallback = null) {
  try {
    const raw = localStorage.getItem(PREFIX + key);
    if (raw === null) return fallback;
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

export function set(key, value) {
  try {
    localStorage.setItem(PREFIX + key, JSON.stringify(value));
    return true;
  } catch (err) {
    // Kota dolduysa en buyuk tuketici onbelleklerdir; onlari bosaltip bir kez daha dene.
    if (err && /quota/i.test(String(err.name || err.message))) {
      purgePrefix('cache:');
      try { localStorage.setItem(PREFIX + key, JSON.stringify(value)); return true; } catch { /* pes */ }
    }
    return false;
  }
}

export function del(key) {
  try { localStorage.removeItem(PREFIX + key); } catch { /* yoksay */ }
}

export function purgePrefix(sub) {
  try {
    const full = PREFIX + sub;
    for (const k of Object.keys(localStorage)) {
      if (k.startsWith(full)) localStorage.removeItem(k);
    }
  } catch { /* yoksay */ }
}

export function keysWithPrefix(sub) {
  try {
    const full = PREFIX + sub;
    return Object.keys(localStorage).filter((k) => k.startsWith(full)).map((k) => k.slice(PREFIX.length));
  } catch {
    return [];
  }
}

/* ----------------------- rastgelelik ----------------------- */

/** Metinden 32-bit tohum (ayni sarki -> ayni "rastgele" nokta). */
export function hashSeed(str) {
  let h = 2166136261 >>> 0;
  const s = String(str);
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

/** mulberry32 - kucuk, hizli, tekrarlanabilir. */
export function rngFrom(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Gercek rastgele (tohumsuz) karistirma - Fisher-Yates. */
export function shuffle(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
