/**
 * Sanatci -> tur cozumleyici.
 *
 * ================== NEDEN BU DOSYA VAR ==================
 * "Albumunu Yap" modunun tur roundlari (rap, R&B, tur harmani) tur bilgisi
 * ister. Spotify bunu VERMIYOR - ve bu bir izin/ayar meselesi degil:
 *
 *   2026-08-17'de gercek jetonla olculdu, sanatci nesnesinin TAMAMI su:
 *     { external_urls, href, id, images, name, type, uri }
 *   `genres`, `popularity`, `followers` alanlari kaldirilmis.
 *     GET /artists/{id}       -> 200 ama `genres` YOK
 *     GET /artists?ids=...    -> 403 Forbidden (toplu uc kapali)
 *     GET /me/top/artists     -> 200, 50 sanatci, hicbirinde `genres` yok
 *     GET /me/following       -> 200, 26 sanatci, hicbirinde `genres` yok
 *
 * Yani tur, uygulamanin ZATEN kullandigi iTunes'dan geliyor (sunucudaki
 * /api/genre ucu, `entity=musicArtist`). Bedava, anahtarsiz, Spotify kotasi
 * harcamiyor ve sunucuda kalici onbellekli.
 *
 * SANATCI bazli, sarki bazli DEGIL - olculdu, daha isabetli:
 *   "Travis Scott SICKO MODE" sarki aramasi -> Dubstep  (karaoke/remix eslesti)
 *   "Travis Scott"            sanatci aramasi -> Hip-Hop/Rap   ✓
 *   "Ezhel Geceler"           sarki aramasi -> R&B/Soul
 *   "Ezhel"                   sanatci aramasi -> Hip-Hop/Rap   ✓
 * Ayrica sanatci basina tek cagri: 500 sarkilik bir havuz ~180 sanatci eder,
 * yani ~180 istek yerine 500 istek atmiyoruz.
 */

import * as store from '../lib/store.js';
import { fold } from '../lib/text.js';

/* --------------------------- kalici onbellek ---------------------------
 * TEK anahtarda harita tutuyoruz, sanatci basina ayri anahtar DEGIL:
 * 600 sanatci 600 localStorage anahtari demek olurdu ve store.set'in kota
 * temizligi (purgePrefix) bunlari tek tek dolasmak zorunda kalirdi.
 * Kayit basina ~40 bayt; 3000 kayit ~120KB, kotada guvenli.
 */
const CACHE_KEY = 'cache:artistGenres';
const CACHE_MAX = 3000;
const TTL_MS = 180 * 24 * 3600 * 1000;   // turler degismez; 6 ay fazlasiyla yeter

let mem = null;      // { [foldedName]: { g: 'Hip-Hop/Rap'|null, at: ms } }
let dirty = false;
let flushTimer = null;

function load() {
  if (mem) return mem;
  const raw = store.get(CACHE_KEY, null);
  mem = (raw && typeof raw === 'object' && !Array.isArray(raw)) ? raw : {};
  return mem;
}

/**
 * Yazmayi topluyoruz. 180 sanatciyi tek tek yazmak 180 JSON.stringify +
 * 180 senkron localStorage yazmasi demek; tarama sirasinda gorunur takilma
 * yapiyordu.
 */
function scheduleFlush() {
  dirty = true;
  if (flushTimer) return;
  flushTimer = setTimeout(flush, 400);
}

export function flush() {
  clearTimeout(flushTimer);
  flushTimer = null;
  if (!dirty || !mem) return;
  dirty = false;
  const keys = Object.keys(mem);
  if (keys.length > CACHE_MAX) {
    // En eskileri at (LRU degil FIFO - tur verisi icin yeterli).
    keys.sort((a, b) => (mem[a].at || 0) - (mem[b].at || 0));
    for (const k of keys.slice(0, keys.length - CACHE_MAX)) delete mem[k];
  }
  store.set(CACHE_KEY, mem);
}

export function cachedCount() {
  return Object.keys(load()).length;
}

export function clearGenreCache() {
  mem = {};
  dirty = false;
  store.del(CACHE_KEY);
}

/* ----------------------------- tur kovalari -----------------------------
 * iTunes'un etiketleri serbest metin ve dile gore degisiyor ("Turkish
 * Hip-Hop/Rap", "Hip-Hop/Rap", "Rap"). Roundlar icin kaba kovalara
 * indiriyoruz; ekranda ise iTunes'un KENDI etiketini gosteriyoruz cunku
 * daha bilgilendirici ("Turkish Hip-Hop/Rap" > "rap").
 *
 * Sira onemli: ilk tutan kural kazanir. "Turkish Hip-Hop/Rap" hem rap hem
 * turkish icerdigi icin rap kurali once gelmeli.
 */
const BUCKET_RULES = [
  ['rap',        /hip[- ]?hop|\brap\b|trap|grime|drill/i],
  ['rnb',        /r&b|rhythm and blues|\bsoul\b|neo[- ]?soul|\bfunk\b|motown/i],
  ['electronic', /electronic|\bdance\b|\bhouse\b|techno|dubstep|trance|drum ?& ?bass|\bedm\b|ambient|downtempo|\bidm\b/i],
  ['metal',      /\bmetal\b|hardcore|thrash/i],
  ['rock',       /\brock\b|alternative|\bpunk\b|grunge|indie|shoegaze|emo/i],
  ['jazz',       /\bjazz\b|\bblues\b|bebop|swing/i],
  ['classical',  /classical|\bopera\b|orchestral|baroque|romantic era/i],
  ['latin',      /latin|reggaeton|salsa|bachata|brazilian|bossa|samba|tango|cumbia/i],
  ['reggae',     /reggae|dancehall|\bska\b|dub\b/i],
  ['folk',       /\bfolk\b|country|singer\/?songwriter|americana|bluegrass|\bworld\b/i],
  ['arabesk',    /arabesque|arabesk|t[uü]rk[uü]|halk m[uü]zi/i],
  ['pop',        /\bpop\b|k-pop|j-pop|schlager|chanson/i],
  ['soundtrack', /soundtrack|film|score|instrumental|new age|easy listening/i],
  ['spoken',     /spoken|comedy|podcast|audiobook|karaoke|children/i],
];

/** iTunes etiketi -> ic kova. Bilinmeyen/eksik icin 'other'. */
export function bucketOf(label) {
  const s = String(label || '');
  if (!s) return 'other';
  for (const [bucket, re] of BUCKET_RULES) if (re.test(s)) return bucket;
  return 'other';
}

/** Bir kovanin oynanabilir bir tur roundu olusturup olusturmadigi.
 *  'spoken' ve 'other' konu basligi olamaz - "Karaoke roundu" sacma olur. */
export const PLAYABLE_BUCKETS = [
  'rap', 'rnb', 'pop', 'rock', 'electronic', 'metal',
  'jazz', 'latin', 'reggae', 'folk', 'arabesk', 'classical', 'soundtrack',
];

/* ---------------------------- cozumleme ---------------------------- */

/** Ayni sanatci icin es zamanli iki istek atmayi engelle. */
const inflight = new Map();

/**
 * "Kistilar" ile "boyle bir sanatci yok" ayri seyler.
 * OLCULDU: iTunes yogun kullanimdan sonra 403 + bos govde donduruyor. Bunu
 * "tursuz sanatci" sayip onbellege yazmak, kullanicinin kutuphanesini kalici
 * olarak tursuz birakirdi. THROTTLED sonucu ONBELLEGE YAZILMAZ ve taramayi
 * kestirir.
 */
export const THROTTLED = Symbol('throttled');

async function fetchGenre(name) {
  const key = fold(name);
  if (inflight.has(key)) return inflight.get(key);

  const p = (async () => {
    // Gecici ag hatalari olculdu (20 sanatciden 1'i patladi), o yuzden
    // tek deneme yeterli degil. Iki deneme, aralarinda kisa bekleme.
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const r = await fetch('/api/genre?artist=' + encodeURIComponent(name));
        if (r.ok) {
          const j = await r.json();
          if (j && j.throttled) return THROTTLED;
          return j && typeof j.genre === 'string' ? j.genre : null;
        }
      } catch { /* asagida tekrar denenir */ }
      if (attempt === 0) await new Promise((res) => setTimeout(res, 300));
    }
    return null;
  })().finally(() => inflight.delete(key));

  inflight.set(key, p);
  return p;
}

/** Onbellekten oku (ag yok). Bilinmiyorsa undefined, "bilinmiyor" ise null. */
export function peekGenre(artistName) {
  const rec = load()[fold(artistName || '')];
  if (!rec) return undefined;
  if (Date.now() - (rec.at || 0) > TTL_MS) return undefined;
  return rec.g;
}

export async function genreFor(artistName) {
  const name = String(artistName || '').trim();
  if (!name) return null;
  const cached = peekGenre(name);
  if (cached !== undefined) return cached;
  const g = await fetchGenre(name);
  // Kisitlanmisiz: HIC yazma. Yoksa bir kotu dakika kullanicinin kutuphanesini
  // aylarca tursuz birakir.
  if (g === THROTTLED) return THROTTLED;
  // Gercek "bulunamadi" sonucunu yaziyoruz ama KISA omurlu olsun diye `at`'i
  // geriye atiyoruz: kalici "tursuz" damgasi da fazla agir olurdu.
  load()[fold(name)] = g ? { g, at: Date.now() } : { g: null, at: Date.now() - TTL_MS + 6 * 3600 * 1000 };
  scheduleFlush();
  return g;
}

/**
 * Bir sarki listesinin turlerini doldurur. Sarkilara `genre` (iTunes etiketi)
 * ve `bucket` (ic kova) alanlarini YERINDE yazar.
 *
 * Sanatci bazli calisir: ayni sanatcinin 40 sarkisi tek istek eder.
 * Cok dinlenen sanatcilar once taranir; boylece tarama yarida kesilse bile
 * havuzun buyuk kismi siniflandirilmis olur.
 *
 * `maxArtists` tarama suresini DOGRUDAN sinirlar (istek sayisi = sanatci
 * sayisi). Kutuphanesinde 900 sanatci olan biri icin sinirsiz tarama dakikalar
 * surerdi; en cok sarkisi olan sanatcilar once tarandigi icin sinir, havuzun
 * kucuk bir kismini degil kuyrugunu kirpar.
 *
 * @param {Array} tracks
 * @param {(p:{done:number,total:number,covered:number})=>void} [onProgress]
 * @param {{cancelled?:()=>boolean, concurrency?:number, maxArtists?:number}} [opts]
 */
export async function indexGenres(tracks, onProgress, opts = {}) {
  const concurrency = opts.concurrency || 5;
  const cancelled = opts.cancelled || (() => false);
  const maxArtists = opts.maxArtists || Infinity;

  // Sanatci -> o sanatcinin sarkilari
  const byArtist = new Map();
  for (const tr of tracks) {
    const primary = (tr.artists && tr.artists[0]) || tr.artist || '';
    if (!primary) continue;
    const key = fold(primary);
    let rec = byArtist.get(key);
    if (!rec) { rec = { name: primary, tracks: [] }; byArtist.set(key, rec); }
    rec.tracks.push(tr);
  }

  // Once onbellekte olanlari uygula - bunlar bedava.
  const pending = [];
  for (const rec of byArtist.values()) {
    const hit = peekGenre(rec.name);
    if (hit !== undefined) applyGenre(rec.tracks, hit);
    else pending.push(rec);
  }

  // Cok sarkisi olan sanatci once: tarama kesilse bile kapsama en yuksek olsun.
  pending.sort((a, b) => b.tracks.length - a.tracks.length);
  // Kuyrugu kirp - tek sarkilik 500 sanatci taramak sureyi 10 kat artirip
  // havuza neredeyse hicbir sey katmiyor.
  const skipped = pending.length > maxArtists ? pending.splice(maxArtists) : [];

  const total = pending.length;
  let done = 0;
  let covered = tracks.length - pending.reduce((n, r) => n + r.tracks.length, 0);

  /* iTunes kisitlamaya basladiginda geri kalan istekleri atmak SAF ZARAR:
   * hepsi 403 doner, kullanici bosuna bekler ve hicbir tur gelmez. Ust uste
   * birkac kisitlama gorunce taramayi kesip elde olanla devam ediyoruz -
   * kismi tur verisi, tur verisi olmamasindan iyidir ve roundlar zaten
   * eksik tur verisine dayanikli (planRounds tur roundunu atlar).
   * NOT: bu iki degisken `report`tan ONCE tanimlanmali - report onlari okuyor
   * ve hemen asagida cagriliyor (TDZ). */
  const THROTTLE_GIVE_UP = 4;
  let throttleRun = 0;
  let throttled = false;

  const report = () => { if (onProgress) onProgress({ done, total, covered, throttled }); };
  report();

  let i = 0;
  const workers = Array.from({ length: Math.min(concurrency, total) }, async () => {
    for (;;) {
      if (cancelled() || throttled) return;
      const idx = i++;
      if (idx >= total) return;
      const rec = pending[idx];
      const g = await genreFor(rec.name);
      if (g === THROTTLED) {
        if (++throttleRun >= THROTTLE_GIVE_UP) {
          throttled = true;
          console.warn('[musicmyn] iTunes tur taramasini kisitladi, tarama kesildi'
            + ` (${done}/${total} sanatci tarandi)`);
          return;
        }
        // Kisitlanan sanatciyi isaretlemiyoruz; sonraki oturumda tekrar denenir.
        continue;
      }
      throttleRun = 0;
      applyGenre(rec.tracks, g);
      done++;
      covered += rec.tracks.length;
      report();
    }
  });
  await Promise.all(workers);
  flush();
  return {
    artists: byArtist.size,
    resolved: done,
    throttled,
    skippedArtists: skipped.length,
    skippedTracks: skipped.reduce((n, r) => n + r.tracks.length, 0),
  };
}

function applyGenre(list, label) {
  const bucket = bucketOf(label);
  for (const tr of list) {
    tr.genre = label || null;
    tr.bucket = bucket;
  }
}

/** Havuzdaki kova dagilimi: [{bucket, n, share}] azalan. */
export function bucketHistogram(tracks) {
  const counts = new Map();
  for (const tr of tracks) {
    const b = tr.bucket || 'other';
    counts.set(b, (counts.get(b) || 0) + 1);
  }
  const total = tracks.length || 1;
  return Array.from(counts, ([bucket, n]) => ({ bucket, n, share: n / total }))
    .sort((a, b) => b.n - a.n);
}
