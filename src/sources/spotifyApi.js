/**
 * Spotify Web API istemcisi + havuz (sarki listesi) kuruculari.
 *
 * UCLARIN GERCEK DURUMU - 2026-08'de gercek bir jetonla OLCULDU.
 * Spotify'in belgeleri bu konuda guncel degil; tahmin etme, `test/live-spotify.mjs`
 * calistir.
 *
 *   CALISAN                              limit tavani
 *     /me, /me/tracks, /me/playlists,    50
 *     /me/albums, /me/top/*, /me/following
 *     /playlists/{id}                    -      (parcalar `items` alaninda)
 *     /playlists/{id}/items              100    <- calma listelerinin YENI ucu
 *     /artists/{id}                      -
 *     /artists/{id}/albums               10     (gunluk kotasi var, bkz. asagi)
 *     /albums/{id}, /albums/{id}/tracks  50
 *     /search                            10     (limit+offset <= 1000)
 *
 *   KAPALI (403)
 *     /playlists/{id}/tracks     -> `items` ile degistirildi. Kendi listen dahil
 *                                   HER liste icin 403. "Editoryal liste engeli"
 *                                   sanilan hatanin gercek sebebi buydu.
 *     /albums?ids=               -> toplu album ucu; tek tek /albums/{id} gerek
 *     /artists/{id}/top-tracks
 *     /artists/{id}/related-artists
 *     editoryal listeler (37i9dQZ...) -> 404
 *
 *   KOTA: uc basina GUNLUK hak var. Bitince 429 + reason QUOTA_EXCEEDED ve
 *   Retry-After ~83000 saniye doner. Beklenmez - bkz. `blockEndpoint`.
 *
 *   HIZ SINIRI: hacim degil ES ZAMANLILIK onemli. 4 es zamanli istek sorunsuz,
 *   8 aninda 429. Bkz. MAX_CONCURRENT.
 *
 * Ayrica Spotify Kasim 2024'te `preview_url`, Onerileri ve Audio Features'i
 * kapatti; ses icin ikinci bir motor (iTunes/Deezer) var.
 */

import { getToken } from './spotifyAuth.js';
import { fold, cleanTitle } from '../lib/text.js';
import { hashSeed, rngFrom } from '../lib/store.js';
import * as store from '../lib/store.js';

const BASE = 'https://api.spotify.com/v1';

/**
 * Pazar (ulke) kodu.
 *
 * Eskiden `market=from_token` kullanilirdi ama Spotify bunu artik bazi uclarda
 * "400 Invalid market code" ile reddediyor - calma listesi parcalari da dahil.
 * Profildeki gercek ISO ulke kodunu kullaniyoruz; bilinmiyorsa parametreyi hic
 * gondermiyoruz (jetonun sahibi zaten dogru ulkeyi belirliyor).
 */
function market() {
  try {
    const p = JSON.parse(localStorage.getItem('musicmyn:spotify:profile') || 'null');
    const c = p && p.country;
    return /^[A-Z]{2}$/.test(String(c || '')) ? c : undefined;
  } catch {
    return undefined;
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ------------------------- hiz sinirlama kapisi -------------------------
 * 2026-08'de gercek bir jetonla olculdu ve sonuc sezgiye aykiri:
 *   200 ARDISIK istek  -> 24 saniyede, tek bir 429 bile yok
 *   es zamanli 4       -> 100 istek 2.9 saniyede, temiz
 *   es zamanli 8 ve 16 -> ILK istekten itibaren HEPSI 429 (Retry-After 5-6sn)
 * Yani Spotify burada toplam hacme degil ES ZAMANLILIGA bakiyor. Tavan 4.
 *
 * 429 gelirse yalnizca o istek degil TUM istekler duraklatilir; yoksa paralel
 * calisan digerleri ayni duvara carpip yeniden tetikliyor ve kilit uzuyor.
 * Bir sanatcinin 90 albumunu tek tek cekerken fark buydu: kilitlenme yerine
 * birkac saniyelik yavaslama.
 */
const MAX_CONCURRENT = 4;
let inFlight = 0;
const slotWaiters = [];
let pausedUntil = 0;

async function acquireSlot() {
  for (;;) {
    const wait = pausedUntil - Date.now();
    if (wait > 0) { await sleep(Math.min(wait, 1500)); continue; }
    if (inFlight < MAX_CONCURRENT) { inFlight++; return; }
    await new Promise((r) => slotWaiters.push(r));
  }
}

function releaseSlot() {
  inFlight = Math.max(0, inFlight - 1);
  const next = slotWaiters.shift();
  if (next) next();
}

/** Es zamanli is havuzu - kapinin dolu kalmasini saglar (Promise.all bariyeri yok). */
async function mapPool(items, worker, concurrency = MAX_CONCURRENT) {
  let i = 0;
  const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    for (;;) {
      const idx = i++;
      if (idx >= items.length) return;
      await worker(items[idx], idx);
    }
  });
  await Promise.all(runners);
}

/* --------------------------- kota takibi ---------------------------
 * Spotify uc BASINA gunluk kota uyguluyor. Kota bitince 429 +
 * `reason: QUOTA_EXCEEDED` + Retry-After ~83000 saniye (~23 saat) doner.
 * Bunu beklemek anlamsiz; ucu oturum boyunca kapali sayip alternatif yola
 * geciyoruz. Ayni uca bir daha istek atmak da bosuna - pesinen elenir.
 */
const QUOTA_THRESHOLD_MS = 20_000;
const blockedEndpoints = new Map();   // uc kalibi -> ne zamana kadar kapali

function blockEndpoint(pathname, waitSec) {
  const key = endpointKey(pathname);
  blockedEndpoints.set(key, Date.now() + waitSec * 1000);
  console.warn(`[musicmyn] ${key}: gunluk kota bitti (~${Math.round(waitSec / 3600)} saat), yedek yola geciliyor`);
}

function blockedFor(pathname) {
  const until = blockedEndpoints.get(endpointKey(pathname));
  if (!until) return 0;
  if (Date.now() >= until) { blockedEndpoints.delete(endpointKey(pathname)); return 0; }
  return until - Date.now();
}

function quotaError(url, waitSec, data) {
  const err = new Error(`Spotify 429 — gunluk kota bitti (${url.pathname})`);
  err.status = 429;
  err.quota = true;
  err.retryAfterSec = waitSec;
  err.endpoint = url.pathname;
  err.query = url.search || '';
  err.body = data || null;
  err.spotifyMessage = (data && data.error && data.error.message) || 'Too many requests (QUOTA_EXCEEDED)';
  return err;
}

async function raw(path, { params, method = 'GET', body, retry = 4 } = {}) {
  const token = await getToken();
  const url = new URL(path.startsWith('http') ? path : BASE + path);
  if (params) for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null) url.searchParams.set(k, v);
  }

  // Kotasi bitmis bir uca istek atmak yalnizca zaman kaybi.
  const blocked = blockedFor(url.pathname);
  if (blocked) throw quotaError(url, Math.round(blocked / 1000), null);

  await acquireSlot();
  let res;
  try {
    res = await fetch(url, {
      method,
      headers: {
        Authorization: 'Bearer ' + token,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
  } finally {
    releaseSlot();
  }

  if (res.status === 204) return null;

  // Govde 429/401 dallarindan ONCE okunmali: hata nesnesine Spotify'in kendi
  // mesajini koyabilmek icin gerekiyor (ve `data`ya erken erisim TDZ hatasi verir).
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { /* bos govde olabilir */ }

  if (res.status === 429) {
    const secs = Number(res.headers.get('Retry-After'));
    const waitSec = Number.isFinite(secs) && secs > 0 ? secs : 3;

    /* Iki cok farkli 429 var ve karistirmak felaket:
     *
     *  a) Kisa sinir  (Retry-After 5-6sn) - cok fazla ES ZAMANLI istek attik.
     *     Cozumu beklemek: birkac saniye durup devam ediyoruz.
     *  b) KOTA        (Retry-After ~83000sn, reason QUOTA_EXCEEDED) - o ucun
     *     GUNLUK hakki bitti. Olculdu: /artists/{id}/albums bu duruma dusuyor.
     *     Burada beklemek 23 saat beklemek demektir; uygulama donar. Onun
     *     yerine ucu "bugunluk kapali" isaretleyip HEMEN hata firlatiyoruz ki
     *     cagiran taraf alternatif yola (arama) gecebilsin. */
    if (waitSec * 1000 > QUOTA_THRESHOLD_MS) {
      blockEndpoint(url.pathname, waitSec);
      throw quotaError(url, waitSec, data);
    }

    if (retry > 0) {
      const wait = waitSec * 1000 + 400;
      // Herkesi durdur, sadece bu istegi degil.
      pausedUntil = Math.max(pausedUntil, Date.now() + wait);
      console.warn(`[musicmyn] hiz siniri, ${Math.round(wait / 1000)}sn duraklatiliyor`);
      await sleep(wait);
      return raw(path, { params, method, body, retry: retry - 1 });
    }
  }
  if (res.status === 401 && retry > 0) {
    // getToken zaten yeniliyor; yarista kalmis eski jeton icin bir sans daha.
    return raw(path, { params, method, body, retry: retry - 1 });
  }

  if (!res.ok) {
    const msg = (data && data.error && (data.error.message || data.error)) || res.statusText;

    // Kendini onaran tekrar: Spotify `limit` degerini begenmediyse once daha
    // kucuk bir limitle dene (sayfalama verimli kalsin), son care olarak
    // parametresiz. Ogrenilen tavan sonraki isteklerde kullanilir, boylece
    // ayni hata bir daha yasanmaz.
    if (res.status === 400 && /limit/i.test(String(msg)) && retry > 0
        && params && params.limit !== undefined) {
      const cur = Number(params.limit);
      const next = cur > 10 ? 10 : cur > 1 ? 1 : 0;
      rememberCap(url.pathname, next || 1);
      const p2 = { ...params };
      if (next) p2.limit = next; else { delete p2.limit; delete p2.offset; }
      return raw(path, { params: p2, method, body, retry: retry - 1 });
    }
    if (res.status === 400 && /offset/i.test(String(msg)) && retry > 0
        && params && params.offset !== undefined) {
      const p2 = { ...params };
      delete p2.offset;
      console.warn('[musicmyn] offset reddedildi, parametresiz tekrar:', url.pathname);
      return raw(path, { params: p2, method, body, retry: retry - 1 });
    }

    // Hata mesajinda TAM ucu ve parametreleri tasiyoruz; aksi halde hangi
    // cagrinin patladigini bulmak imkansiz oluyor.
    const err = new Error(`Spotify ${res.status} — ${msg}\n${url.pathname}${url.search}`);
    err.status = res.status;
    err.body = data;
    err.endpoint = url.pathname;
    err.query = url.search;
    err.spotifyMessage = String(msg);
    throw err;
  }
  return data;
}

export const api = raw;

/**
 * Uc basina izin verilen en buyuk `limit`.
 *
 * ONEMLI: Spotify'in BELGELERI YANILTICI. 2026-08'de gercek bir jetonla olculdu:
 *   /artists/{id}/albums  → belgede 50, GERCEKTE 10 (20 bile "400 Invalid limit")
 *   /search               → belgede 50, GERCEKTE 10
 *   /me/*                 → 50 (normal)
 * Bu yuzden hem statik tablo hem de calisma aninda ogrenen bir tavan var.
 */
const STATIC_CAPS = [
  [/^\/artists\/[^/]+\/albums/, 10],
  [/^\/search/, 10],
  [/^\/playlists\/[^/]+\/(items|tracks)/, 100],
  [/^\/albums\/[^/]+\/tracks/, 50],
];

/** Calisma aninda ogrenilen tavanlar: "/artists/{id}/albums" -> 10 */
const learnedCaps = new Map();

/** Kimlikleri {id} ile degistirip uc kalibini cikarir. */
function endpointKey(pathname) {
  return pathname.replace(/^\/v1/, '').replace(/\/[A-Za-z0-9]{18,}/g, '/{id}');
}

function maxLimitFor(path) {
  const key = endpointKey(path);
  if (learnedCaps.has(key)) return learnedCaps.get(key);
  for (const [re, cap] of STATIC_CAPS) if (re.test(path)) return cap;
  return 50;
}

function rememberCap(pathname, value) {
  const key = endpointKey(pathname);
  const cur = learnedCaps.get(key);
  if (cur === undefined || value < cur) {
    learnedCaps.set(key, value);
    console.warn(`[musicmyn] ${key} icin limit tavani ${value} olarak ogrenildi`);
  }
}

/** Imlec (cursor) tabanli uclar `offset` kabul etmez, gonderirsek 400 doner. */
function usesCursor(path) {
  return path.startsWith('/me/following');
}

/**
 * Sayfali uclari sonuna kadar toplar.
 *
 * Ilk sayfa hata verirse hatayi yukari firlatiyoruz (kullanici sebebini gormeli),
 * ama sonraki sayfalarda takiliyorsak o ana kadar toplananla devam ediyoruz:
 * 2000 sarkilik bir kutuphanenin 7. sayfasindaki gecici bir hata yuzunden
 * oyunun hic baslamamasi kabul edilemez.
 */
async function paginate(path, { params, limit = 50, max = 5000, onProgress } = {}) {
  const out = [];
  const lim = Math.max(1, Math.min(limit, maxLimitFor(path)));
  let url = null;
  let first = true;
  let pages = 0;

  while (out.length < max && pages < 60) {
    let page;
    try {
      page = first
        ? await raw(path, { params: usesCursor(path) ? { ...params, limit: lim } : { ...params, limit: lim, offset: 0 } })
        : await raw(url);
    } catch (err) {
      if (first) throw err;
      console.warn('[musicmyn] sayfalama yarida kesildi:', err.message);
      break;
    }
    first = false;
    pages++;
    const items = (page && (page.items || page.artists?.items)) || [];
    out.push(...items);
    if (onProgress) onProgress(out.length);
    const next = page && (page.next || page.artists?.next);
    if (!next || !items.length) break;
    url = next;
  }
  return out.slice(0, max);
}

/* ------------------------ normalizasyon ------------------------ */

/** Spotify track nesnesini oyunun ic bicimine cevirir. */
export function normalizeTrack(t, albumFallback) {
  if (!t || !t.id) return null;
  // Yerel dosyalar SDK ile calinamaz ve onizlemesi de yoktur.
  if (t.is_local || (t.uri && t.uri.startsWith('spotify:local'))) return null;
  // Calma listelerinde podcast bolumleri de gelebiliyor; onlar oyuna girmemeli.
  if (t.type && t.type !== 'track') return null;
  if (!t.artists || !t.artists.length) return null;
  const album = t.album || albumFallback || null;
  const art = album && album.images && album.images.length
    ? (album.images.find((i) => i.width && i.width <= 400) || album.images[album.images.length - 1] || album.images[0]).url
    : null;
  const artists = (t.artists || []).map((a) => a.name).filter(Boolean);
  // Yayin yili. `release_date_precision` "year" olabilir ("1998"), o yuzden
  // Date.parse degil ilk dort haneyi aliyoruz.
  const rd = String((album && album.release_date) || '');
  const year = /^\d{4}/.test(rd) ? Number(rd.slice(0, 4)) : null;
  return {
    id: t.id,
    uri: t.uri || `spotify:track:${t.id}`,
    title: t.name || '',
    artists,
    artist: artists.join(', '),
    album: (album && album.name) || '',
    art,
    durationMs: t.duration_ms || 0,
    // OLCULDU 2026-08-17: Spotify `popularity` alanini parca nesnesinden de
    // kaldirdi (sanatcidan `genres`/`followers`/`popularity` ile birlikte).
    // Yani bu deger artik pratikte HER ZAMAN 45. Alani kaldirmiyoruz cunku
    // dedupeTracks ve scoring.js okuyor; ama "populerlik sinyali" saymayin.
    popularity: typeof t.popularity === 'number' ? t.popularity : 45,
    isrc: (t.external_ids && t.external_ids.isrc) || null,
    spotifyUrl: (t.external_urls && t.external_urls.spotify) || `https://open.spotify.com/track/${t.id}`,
    source: 'spotify',

    /* --- "Albumunu Yap" modunun kullandigi alanlar ---
       Hepsi bugun olculdu ve HALA doniyor. Bunlar popularity/genres gidince
       elimizde kalan tek nesnel sinyaller: albumun kacinci parcasi (intro/
       kapanis roundlari), yayin yili (zaman kapsulu), sure (ara nefes),
       album turu (derin kesit) ve konuk sanatci sayisi. */
    year,
    trackNo: t.track_number || null,
    albumTracks: (album && album.total_tracks) || null,
    albumType: (album && album.album_type) || null,
    explicit: !!t.explicit,
  };
}

/** Ayni sarkinin remaster/farkli album kopyalarini teke indirir. */
export function dedupeTracks(list) {
  const seen = new Map();
  for (const t of list) {
    if (!t) continue;
    const key = fold(cleanTitle(t.title)) + '|' + fold((t.artists && t.artists[0]) || t.artist || '');
    if (!key.trim() || key === '|') continue;
    const prev = seen.get(key);
    // Ayni sarkidan en populer kaydi tut - onizleme eslesmesi de daha kolay olur.
    if (!prev || (t.popularity || 0) > (prev.popularity || 0)) seen.set(key, t);
  }
  return Array.from(seen.values());
}

/* --------------------------- kullanici --------------------------- */

export async function me() {
  return raw('/me');
}

/* ---------------------------- havuzlar ---------------------------- */

/**
 * @param {Function} [onProgress]
 * @param {number} [max] Ust sinir. Begenilenler 3000+ olabiliyor (kullanicida
 *   3101 = 62 sayfa ≈ 8 saniye). Oyun icin hepsi gerekli, ama "Albumunu Yap"
 *   modu 10 parca seciyor; orada sinir koyuyoruz. `/me/tracks` yeniden eskiye
 *   siralandigi icin kirpilan kisim en eski kayitlardir.
 */
export async function likedSongs(onProgress, max = 5000) {
  const items = await paginate('/me/tracks', {
    params: { market: market() },
    limit: 50,
    max,
    onProgress,
  });
  // `added_at` PARCADA degil kayit satirinda duruyor. "Albumunu Yap"in
  // "yeni kan" roundu bunu kullaniyor (Spotify /me/player/recently-played'i
  // izin listemizde olmadigi icin 403 veriyor; kutuphaneye ekleme tarihi
  // elimizdeki en iyi "son donem" sinyali).
  return dedupeTracks(items.map((i) => {
    const n = normalizeTrack(i && i.track);
    if (n && i && i.added_at) {
      const ms = Date.parse(i.added_at);
      if (Number.isFinite(ms)) n.addedAt = ms;
    }
    return n;
  }).filter(Boolean));
}

/**
 * Parca sayisi.
 * Yeni sekilde sayfalayici `items`, eskisinde `tracks` altinda. Ikisi de yoksa
 * `null` doner - "0 sarki" ile "sayiyi bilmiyoruz" ayni sey DEGIL: 0 sanip
 * listeyi elemek, kullanicinin butun listelerini gizler.
 */
function trackTotal(p) {
  const n = (p && p.items && p.items.total) ?? (p && p.tracks && p.tracks.total);
  return typeof n === 'number' ? n : null;
}

export async function myPlaylists() {
  const items = await paginate('/me/playlists', { limit: 50, max: 500 });
  return items.filter(Boolean).map((p) => ({
    id: p.id,
    name: p.name,
    count: trackTotal(p),
    art: (p.images && p.images[0] && p.images[0].url) || null,
    owner: (p.owner && p.owner.display_name) || '',
    ownerId: (p.owner && p.owner.id) || '',
    url: (p.external_urls && p.external_urls.spotify) || '',
  }));
}

export async function playlistMeta(id) {
  const p = await raw(`/playlists/${id}`, {
    params: { fields: 'id,name,images,owner(display_name,id),items(total),tracks(total),external_urls' },
  });
  return {
    id: p.id,
    name: p.name,
    count: trackTotal(p),
    art: (p.images && p.images[0] && p.images[0].url) || null,
    owner: (p.owner && p.owner.display_name) || '',
    ownerId: (p.owner && p.owner.id) || '',
    url: (p.external_urls && p.external_urls.spotify) || '',
  };
}

/**
 * Meta veriyi almaya calisir ama basarisiz olursa PATLAMAZ.
 * Spotify bazen listenin kendisine 403/404 verirken parcalarina izin veriyor;
 * meta yuzunden tum akisi durdurmak gereksiz.
 */
export async function playlistMetaSafe(id) {
  try {
    return await playlistMeta(id);
  } catch (err) {
    console.warn('[musicmyn] calma listesi meta alinamadi:', err.message);
    return { id, name: '', art: null, count: null, owner: '', ownerId: '', url: '', error: err };
  }
}

/** Spotify hatasini kullaniciya anlatilabilir bir sinifa cevirir. */
export function classifyError(err) {
  const s = err && err.status;
  const m = String((err && err.spotifyMessage) || (err && err.message) || '');
  if (s === 401) return 'AUTH';
  if (s === 403) return 'FORBIDDEN';
  if (s === 404) return 'NOT_FOUND';
  // Kota, gecici hiz sinirindan farkli: beklemekle gecmez, ertesi gunu bekler.
  if (s === 429 && (err.quota || /quota/i.test(m))) return 'QUOTA';
  if (s === 429) return 'RATE';
  if (s === 400 && /market/i.test(m)) return 'MARKET';
  if (s === 400) return 'BAD_REQUEST';
  return 'OTHER';
}

/*
 * Calma listesi parcalari.
 *
 * ONEMLI - 2026-08'de gercek bir jetonla olculdu: Spotify calma listelerini
 * "tracks" modelinden "items" modeline gecirdi ve ESKI UCU KAPATTI:
 *
 *   GET /playlists/{id}/tracks   -> 403 Forbidden   (HER liste icin, kendi
 *                                   listen dahil - "editoryal liste" sanilan
 *                                   403'un gercek sebebi buydu)
 *   GET /playlists/{id}/items    -> 200 OK          (yeni uc, limit tavani 100)
 *
 * Sekil de degisti: her satirdaki parca artik `track` degil `item` alaninda,
 * ve calma listesi nesnesindeki sayfalayici `tracks` degil `items`.
 * Yeni uc bir gun kapanirsa diye eski yol yedek olarak duruyor.
 */
const TRACK_FIELDS = 'id,uri,type,name,duration_ms,popularity,is_local,external_ids,external_urls,artists(name),album(name,images)';
/** Sadece ihtiyacimiz olan alanlari isteyip yanit boyutunu ~5 kat kucultuyoruz. */
const PL_FIELDS = (key) => `next,total,items(is_local,${key}(${TRACK_FIELDS}))`;

/** Hem yeni (`item`) hem eski (`track`) satir seklini kabul eder. */
function entryToTrack(entry) {
  if (!entry) return null;
  if (entry.is_local) return null;          // yerel dosya: ne calinir ne onizlenir
  return normalizeTrack(entry.item || entry.track);
}

export async function playlistTracks(id, onProgress) {
  let firstError = null;

  // 1) Yeni uc.
  try {
    const items = await paginate(`/playlists/${id}/items`, {
      params: { market: market(), additional_types: 'track', fields: PL_FIELDS('item') },
      limit: 100,
      onProgress,
    });
    return dedupeTracks(items.map(entryToTrack).filter(Boolean));
  } catch (err) {
    firstError = err;
    console.warn('[musicmyn] /items basarisiz, eski /tracks ucu deneniyor:', err.message);
  }

  // 2) Eski uc - yeni uc bulunmayan/kapali bir dagitimda hâlâ calisabilir.
  try {
    const items = await paginate(`/playlists/${id}/tracks`, {
      params: { market: market(), additional_types: 'track', fields: PL_FIELDS('track') },
      limit: 100,
      onProgress,
    });
    return dedupeTracks(items.map(entryToTrack).filter(Boolean));
  } catch (err) {
    // Ilk hatayi firlatiyoruz: kullanicinin gormesi gereken, DENENEN ILK yolun
    // neden basarisiz oldugu. Eski ucun hatasi yaniltici olurdu.
    console.warn('[musicmyn] eski uc da basarisiz:', err.message);
    throw firstError || err;
  }
}

export async function topTracks(range = 'medium_term') {
  const items = await paginate('/me/top/tracks', { params: { time_range: range }, limit: 50, max: 200 });
  return dedupeTracks(items.map((t) => normalizeTrack(t)).filter(Boolean));
}

export async function savedAlbums(onProgress) {
  const items = await paginate('/me/albums', { params: { market: market() }, limit: 50, onProgress });
  const out = [];
  for (const it of items) {
    const alb = it && it.album;
    if (!alb) continue;
    for (const t of (alb.tracks && alb.tracks.items) || []) {
      const n = normalizeTrack(t, alb);
      if (n) out.push(n);
    }
  }
  return dedupeTracks(out);
}

export async function followedArtists() {
  const items = await paginate('/me/following', { params: { type: 'artist' }, limit: 50, max: 500 });
  return items.filter(Boolean).map((a) => ({
    id: a.id,
    name: a.name,
    art: (a.images && a.images[a.images.length - 1] && a.images[a.images.length - 1].url) || null,
    followers: (a.followers && a.followers.total) || 0,
  }));
}

export async function topArtists(range = 'long_term', limit = 10) {
  const data = await raw('/me/top/artists', { params: { time_range: range, limit: Math.min(50, Math.max(limit, 5)) } });
  return ((data && data.items) || []).filter(Boolean).map((a) => ({
    id: a.id,
    name: a.name,
    art: (a.images && a.images[a.images.length - 1] && a.images[a.images.length - 1].url) || null,
  }));
}

/**
 * "Sana Ozel" havuzu: %70 tum zamanlarin en cok dinlenenleri,
 * %30 en cok dinlenen 3 sanatcinin TUM katalogundan rastgele secim.
 *
 * Sanatci secimi tohumlanmis: havuz her acilista ayni kalsin ki
 * "havuz bitene kadar tekrar yok" ilerlemesi tutarli olsun.
 */
export async function personalMix(onProgress) {
  let top = await topTracks('long_term');
  if (onProgress) onProgress(top.length);
  // long_term bazi hesaplarda az sonuc veriyor; medium_term ile tamamla.
  if (top.length < 40) {
    const extra = await topTracks('medium_term');
    top = dedupeTracks(top.concat(extra));
    if (onProgress) onProgress(top.length);
  }
  if (!top.length) return { tracks: [], artists: [] };

  const artists = (await topArtists('long_term', 10)).slice(0, 3);
  const catalogue = [];
  for (const a of artists) {
    try {
      const tr = await artistTracks(a.id, a.name);
      catalogue.push(...tr);
    } catch { /* tek sanatci basarisiz olursa digerleriyle devam */ }
    if (onProgress) onProgress(top.length + catalogue.length);
  }

  const topKeys = new Set(top.map((t) => fold(cleanTitle(t.title)) + '|' + fold(t.artists[0] || '')));
  const fresh = catalogue.filter((t) => !topKeys.has(fold(cleanTitle(t.title)) + '|' + fold(t.artists[0] || '')));

  // 70/30 orani: en cok dinlenenlerin tamami + orani tutturacak kadar rastgele.
  const wantRandom = Math.min(fresh.length, Math.round(top.length * 3 / 7));
  const seed = hashSeed(artists.map((a) => a.id).join(':') || 'musicmyn');
  const picked = seededPick(fresh, wantRandom, seed);

  return { tracks: dedupeTracks(top.concat(picked)), artists, topCount: top.length, randomCount: picked.length };
}

/** Tohumlanmis rastgele secim - ayni girdi hep ayni sonucu verir. */
function seededPick(arr, n, seed) {
  if (n >= arr.length) return arr.slice();
  const rnd = rngFrom(seed);
  const idx = arr.map((_, i) => i);
  for (let i = idx.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [idx[i], idx[j]] = [idx[j], idx[i]];
  }
  return idx.slice(0, n).map((i) => arr[i]);
}

export async function searchArtists(q) {
  if (!q || !q.trim()) return [];
  const data = await raw('/search', { params: { q: q.trim(), type: 'artist', limit: 10 } });
  return ((data && data.artists && data.artists.items) || []).map((a) => ({
    id: a.id,
    name: a.name,
    art: (a.images && a.images[a.images.length - 1] && a.images[a.images.length - 1].url) || null,
    followers: (a.followers && a.followers.total) || 0,
    genres: a.genres || [],
  }));
}

/**
 * Bir sanatcinin oynanabilir tum sarkilari.
 * Albumleri cekip her albumun parcalarini topluyoruz; sonra sanatciya ait
 * olmayanlari (misafir oldugu derlemeler) ve tekrarlari eliyoruz.
 */
/* ------------------------ sanatci katalogu onbellegi ------------------------
 * Bir sanatcinin katalogunu kurmak 60-90 istek tutuyor ve Spotify'in GUNLUK
 * kotasi bunu sinirsiz kaldirmiyor (olculdu: hem /search hem
 * /artists/{id}/albums bir gunde tukenebiliyor). Ayni sanatciyi ikinci kez
 * acmak SIFIR istek etmeli - hem hizli hem de kotayi koruyor.
 */
const ARTIST_TTL_MS = 7 * 24 * 3600 * 1000;
const ARTIST_CACHE_MAX = 6;             // ~6 x 60KB, localStorage kotasinda guvenli

function artistCacheKey(artistId, includeFeatures) {
  return `cache:artist:${artistId}${includeFeatures ? ':feat' : ''}`;
}

function readArtistCache(artistId, includeFeatures) {
  const hit = store.get(artistCacheKey(artistId, includeFeatures), null);
  if (!hit || !Array.isArray(hit.tracks) || !hit.tracks.length) return null;
  if (Date.now() - (hit.at || 0) > ARTIST_TTL_MS) return null;
  return hit.tracks;
}

function writeArtistCache(artistId, includeFeatures, tracks) {
  // En eskiyi at - kota dolup yazma basarisiz olursa hic onbellek olmamasindansa.
  const keys = store.keysWithPrefix('cache:artist:');
  if (keys.length >= ARTIST_CACHE_MAX) {
    const aged = keys
      .map((k) => ({ k, at: (store.get(k, null) || {}).at || 0 }))
      .sort((a, b) => a.at - b.at);
    for (const { k } of aged.slice(0, keys.length - ARTIST_CACHE_MAX + 1)) store.del(k);
  }
  store.set(artistCacheKey(artistId, includeFeatures), { at: Date.now(), tracks });
}

export async function artistTracks(artistId, artistName, onProgress, options = {}) {
  const includeFeatures = !!options.includeFeatures;
  const errors = [];

  if (!options.noCache) {
    const cached = readArtistCache(artistId, includeFeatures);
    if (cached) {
      if (onProgress) onProgress(cached.length);
      const list = cached.slice();
      list.partialErrors = 0;
      list.fromCache = true;
      return list;
    }
  }

  /* 1) Albumler. Bu adim tamamen coker de bir seyler kurtarmak icin
        top-tracks'e dusuyoruz - hic sarki gelmemesindense 10 sarki iyidir. */
  let albums = [];
  try {
    albums = await paginate(`/artists/${artistId}/albums`, {
      params: {
        // appears_on = baska sanatcilarin yayinlarinda konuk oldugu parcalar.
        include_groups: includeFeatures ? 'album,single,appears_on' : 'album,single',
        market: market(),
      },
      // Bu ucun gercek tavani 10 (belgede 50 yaziyor ama 20 bile reddediliyor).
      limit: 10,
      max: includeFeatures ? 300 : 200,
    });
  } catch (err) {
    errors.push(err);
    console.warn('[musicmyn] albumler alinamadi, aramaya dusulecek:', err.message);
  }

  // Ayni albumun "Deluxe / Remastered / farkli ulke" kopyalarini ele.
  const uniqueAlbums = [];
  const seenAlbum = new Set();
  for (const a of albums) {
    if (!a || !a.id) continue;
    const key = fold(cleanTitle(a.name)) + '|' + (a.total_tracks || 0);
    if (seenAlbum.has(key)) continue;
    seenAlbum.add(key);
    uniqueAlbums.push(a);
  }

  const wanted = fold(artistName || '');
  const keep = (n) => {
    if (!wanted) return true;
    // Feature'lar kapaliysa yalnizca ANA sanatcisi o kisi olan parcalar.
    // ("Sarki (feat. X)" yine girer, cunku ana sanatci hala o.)
    return includeFeatures
      ? n.artists.some((a) => fold(a) === wanted)
      : fold(n.artists[0] || '') === wanted;
  };

  /* 2) Album parcalari.
        TOPLU /albums?ids= ucu 403 doner (olculdu), o yuzden her album TEK TEK
        /albums/{id} ile cekiliyor. Yavas olmasin diye 4'lu gruplar hâlinde
        es zamanli; hiz sinirina takilmamak icin daha fazlasina cikilmiyor.
        Bir album patlarsa digerleri devam eder. */
  const out = [];
  const MAX_ALBUMS = 150;
  const targets = uniqueAlbums.slice(0, MAX_ALBUMS);
  let done = 0;

  // Sabit gruplar yerine is havuzu: gruplu Promise.all her turda EN YAVAS
  // istegi bekliyordu, kapinin dort yuvasi bos kaliyordu. Havuzda bir istek
  // biter bitmez yerine yenisi giriyor - Drake'in 90 albumu ~10sn yerine ~4sn.
  await mapPool(targets, async (a) => {
    try {
      const alb = await raw(`/albums/${a.id}`, { params: { market: market() } });
      for (const t of (alb && alb.tracks && alb.tracks.items) || []) {
        const n = normalizeTrack(t, alb);
        if (n && keep(n)) out.push(n);
      }
    } catch (err) {
      errors.push(err);
    }
    done++;
    if (onProgress) onProgress(out.length, { done, total: targets.length });
  });

  /* 3) Album yolu az sonuc verdiyse ARAMA ucuyla TAMAMLA (yedek degil, ikinci
        kaynak). Olculdu: yalnizca arama ile Drake 321, Tarkan 285, Daft Punk
        313 tekil parca veriyor - album yuruyusuyle ayni mertebede. Ustelik
        tamamen ayri bir uc, yani /artists/{id}/albums kotasi bittiginde
        (429 QUOTA_EXCEEDED, ~23 saat) sanatci modu calismaya devam ediyor. */
  if (out.length < 60) {
    try {
      const viaSearch = await artistTracksViaSearch(artistName, onProgress);
      out.push(...viaSearch.filter(keep));
    } catch (err) {
      errors.push(err);
      console.warn('[musicmyn] arama kaynagi basarisiz:', err.message);
    }
  }

  // NOT: eskiden burada /artists/{id}/top-tracks son caresi vardi.
  // O uc bu uygulamada 403 donuyor (olculdu), bu yuzden kaldirildi.

  const tracks = dedupeTracks(out);
  if (!tracks.length && errors.length) throw errors[0];
  // Kota hatasi "kismi basarisizlik" DEGIL: planli yedek yol devreye girdi ve
  // katalog eksiksiz geldi. Kullaniciyi uyarmak yanlis alarm olurdu.
  tracks.partialErrors = errors.filter((e) => !e.quota).length;
  tracks.degraded = errors.some((e) => e.quota);
  // Yarim kalmis bir katalogu onbellege almak, kullaniciyi bir hafta boyunca
  // eksik havuza mahkum eder - yalnizca saglikli sonuclari sakliyoruz.
  if (tracks.length >= 40 && !tracks.degraded) writeArtistCache(artistId, includeFeatures, tracks.slice());
  return tracks;
}

/**
 * Sanatci sarkilarini YALNIZCA arama ucuyla toplar.
 *
 * Neden ayri bir yol: /artists/{id}/albums ve /albums uclari bazi hesaplarda
 * 403 donebiliyor. /search tamamen farkli bir uc, hicbir kullanici izni
 * gerektirmiyor ve `artist:"Ad"` alan filtresiyle o sanatcinin parcalarini
 * dogrudan veriyor. Album yuruyusu coktugunde oyun yine de oynanabiliyor.
 */
export async function artistTracksViaSearch(artistName, onProgress, maxTracks = 300) {
  const name = String(artistName || '').replace(/["\\]/g, '').trim();
  if (!name) return [];
  const wanted = fold(name);
  const out = [];
  const seenIds = new Set();

  // /search'un gercek limit tavani 10 (belgede 50 yaziyor).
  const page = maxLimitFor('/search');
  let emptyRun = 0;
  let staleRun = 0;

  // Spotify arama siniri: limit + offset <= 1000.
  for (let offset = 0; offset + page <= 1000 && out.length < maxTracks; offset += page) {
    let data;
    try {
      data = await raw('/search', {
        params: { q: `artist:"${name}"`, type: 'track', limit: page, offset, market: market() },
      });
    } catch (err) {
      if (offset === 0) throw err;
      break;                              // sonraki sayfalar patlarsa elde olanla devam
    }
    const items = (data && data.tracks && data.tracks.items) || [];
    let fresh = 0;
    for (const t of items) {
      const n = normalizeTrack(t);
      if (n && n.artists.some((a) => fold(a) === wanted) && !seenIds.has(n.id)) {
        seenIds.add(n.id);
        out.push(n);
        fresh++;
      }
    }
    if (onProgress) onProgress(out.length);

    // KISA SAYFADA DURMA. Spotify aramasi tutarsiz: offset 0'da "total 5" derken
    // offset 500'de 690 sonuc donebiliyor (olculdu). Eskiden ilk kisa sayfada
    // kesiliyorduk ve sanatci basina ~2 sarki geliyordu.
    // Durma sartlari: ust uste iki BOS sayfa, ya da ust uste alti sayfa boyunca
    // tek bir YENI parca bile gelmemesi (havuz gercekten tukendi).
    if (!items.length) { if (++emptyRun >= 2) break; } else { emptyRun = 0; }
    if (!fresh) { if (++staleRun >= 6) break; } else { staleRun = 0; }
  }
  return out;
}

/**
 * Baglanti teshisi: her ucu tek tek deneyip hangisinin calistigini soyler.
 * 403/401 gibi hatalarin sebebini uzaktan tahmin etmek yerine olcuyoruz.
 */
export async function diagnose() {
  const step = async (name, fn, note) => {
    const t0 = Date.now();
    try {
      await fn();
      return { name, ok: true, ms: Date.now() - t0, note };
    } catch (err) {
      return {
        name, ok: false, ms: Date.now() - t0, note,
        status: err.status || 0,
        message: err.spotifyMessage || err.message,
        endpoint: err.endpoint || '',
      };
    }
  };

  const results = [];
  results.push(await step('Profil  /me', () => raw('/me')));
  results.push(await step('Arama  /search', () => raw('/search', { params: { q: 'queen', type: 'artist', limit: 1 } })));

  // Sanatci zinciri - artist modunun tam olarak kullandigi uclar
  let artistId = null;
  results.push(await step('Sanatci bul', async () => {
    const s = await raw('/search', { params: { q: 'Queen', type: 'artist', limit: 1 } });
    artistId = s && s.artists && s.artists.items[0] && s.artists.items[0].id;
    if (!artistId) throw new Error('sanatci bulunamadi');
  }));
  if (artistId) {
    let albumId = null;
    results.push(await step('Sanatci albumleri  /artists/{id}/albums', async () => {
      const a = await raw(`/artists/${artistId}/albums`, { params: { include_groups: 'album', market: market(), limit: 10 } });
      albumId = a && a.items && a.items[0] && a.items[0].id;
    }, 'limit tavani 10'));
    if (albumId) {
      results.push(await step('Album detayi  /albums/{id}', () => raw(`/albums/${albumId}`, { params: { market: market() } })));
      results.push(await step('Toplu album  /albums?ids=  (403 NORMAL)',
        () => raw('/albums', { params: { ids: albumId, market: market() } }), 'bu uygulamada kapali'));
    }
    results.push(await step('Sanatci parca aramasi  /search?artist:', () =>
      raw('/search', { params: { q: 'artist:"Queen"', type: 'track', limit: 10, market: market() } }), 'limit tavani 10'));
    results.push(await step('Sanatci top-tracks  (403 NORMAL)',
      () => raw(`/artists/${artistId}/top-tracks`, { params: { market: market() } }), 'bu uygulamada kapali'));
  }

  results.push(await step('Begenilen sarkilar  /me/tracks', () => raw('/me/tracks', { params: { limit: 1 } }), 'user-library-read'));

  // Calma listesi zinciri - 403'un asil kaynagi buydu.
  let plId = null;
  results.push(await step('Calma listelerim  /me/playlists', async () => {
    const d = await raw('/me/playlists', { params: { limit: 1 } });
    plId = d && d.items && d.items[0] && d.items[0].id;
  }, 'playlist-read-private'));
  if (plId) {
    results.push(await step('Liste parcalari  /playlists/{id}/items',
      () => raw(`/playlists/${plId}/items`, { params: { limit: 1, market: market() } }), 'oyunun kullandigi YENI uc'));
    results.push(await step('Eski uc  /playlists/{id}/tracks  (403 NORMAL)',
      () => raw(`/playlists/${plId}/tracks`, { params: { limit: 1 } }), 'Spotify kapatti - "items" ile degistirildi'));
  }
  results.push(await step('Takip edilenler  /me/following', () => raw('/me/following', { params: { type: 'artist', limit: 1 } }), 'user-follow-read'));
  results.push(await step('En cok dinlenenler  /me/top/tracks', () => raw('/me/top/tracks', { params: { limit: 1 } }), 'user-top-read'));
  results.push(await step('Editoryal liste (engelli olmasi NORMAL)',
    () => raw('/playlists/37i9dQZF1DXcBWIGoYBM5M', { params: { fields: 'id' } }), 'Spotify Kasim 2024\'te kapatti'));

  return results;
}

/** Spotify'in kendi urettigi/editoryal liste mi? */
export function isSpotifyOwnedPlaylist(id) {
  return /^37i9dQZ/.test(String(id || ''));
}

export async function artistTopTracks(artistId) {
  const data = await raw(`/artists/${artistId}/top-tracks`, { params: { market: market() } });
  return dedupeTracks(((data && data.tracks) || []).map((t) => normalizeTrack(t)).filter(Boolean));
}

/* --------------------------- oynatma kontrolu --------------------------- */

export async function transferPlayback(deviceId, play = false) {
  return raw('/me/player', { method: 'PUT', body: { device_ids: [deviceId], play } });
}

export async function playOn(deviceId, uris, positionMs = 0) {
  return raw('/me/player/play', {
    params: { device_id: deviceId },
    method: 'PUT',
    body: { uris, position_ms: Math.max(0, Math.round(positionMs)) },
  });
}

/* ------------------------------ yardimcilar ----------------------------- */

/** Calma listesi baglantisi/URI'si/kimligi -> kimlik */
export function parsePlaylistId(input) {
  const s = String(input || '').trim();
  if (!s) return null;
  let m = s.match(/playlist[/:]([A-Za-z0-9]{22})/);
  if (m) return m[1];
  m = s.match(/^([A-Za-z0-9]{22})$/);
  if (m) return m[1];
  return null;
}

