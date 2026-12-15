/**
 * Musicmyn - sifir bagimlilikli statik sunucu + kucuk API proxy'si.
 *
 * Neden bir sunucuya ihtiyac var?
 *  1) Spotify OAuth redirect URI'si http://127.0.0.1:<port>/callback olmali (file:// calismaz).
 *  2) Web Playback SDK yalnizca "secure context"te calisir; 127.0.0.1 guvenli sayilir.
 *  3) iTunes/Deezer arama uclari tarayiciya CORS basligi gondermiyor -> burada proxy'liyoruz.
 *  4) Onizleme sesini ArrayBuffer olarak indirip ornek-hassas (sample accurate) calabilmek icin
 *     sesin de ayni origin'den gelmesi gerekiyor -> /api/audio proxy'si.
 *
 * Calistirma:  node server.js        (istege bagli: PORT=5173)
 */

import { createServer } from 'node:http';
import { readFile, mkdir, writeFile, rename } from 'node:fs/promises';
import { existsSync, readFileSync, renameSync } from 'node:fs';
import { extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDevBridge } from './devbridge.js';

const ROOT = fileURLToPath(new URL('.', import.meta.url));
const PORT = Number(process.env.PORT || 5173);
// Yerelde 127.0.0.1 (Spotify'in loopback redirect kurali icin sart).
// Yayinda (NODE_ENV=production) her arayuzden dinlemek zorundayiz; Render gibi
// platformlar konteynerin disindan baglanir ve 127.0.0.1'e vurulan port gorunmez.
const HOST = process.env.HOST || (process.env.NODE_ENV === 'production' ? '0.0.0.0' : '127.0.0.1');

/**
 * Istege bagli ORTAK Spotify Client ID.
 *
 * Bos birakilirsa (varsayilan) herkes Ayarlar'dan kendi Client ID'sini girer -
 * boylece Spotify uygulamasinin 25 kisilik gelistirme modu sinirina takilmayiz.
 * Ortam degiskeni verilirse istemci bunu varsayilan olarak kullanir; kullanici
 * yine de kendi ID'sini girip ustune yazabilir. Burada SECRET YOK: Client ID
 * zaten herkese acik bir degerdir, akis PKCE olarak kaliyor.
 */
const PUBLIC_CLIENT_ID = (process.env.SPOTIFY_CLIENT_ID || '').trim();
const CACHE_DIR = join(ROOT, '.cache');
const CACHE_FILE = join(CACHE_DIR, 'lookup.json');
const DATA_DIR = join(ROOT, '.data');
const BOARD_FILE = join(DATA_DIR, 'leaderboard.json');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.m4a': 'audio/mp4',
  '.mp3': 'audio/mpeg',
  '.txt': 'text/plain; charset=utf-8',
};

/* ------------------------------------------------------------------ */
/* Kalici arama onbellegi (iTunes/Deezer sonuclari degismez, saklayalim) */
/* ------------------------------------------------------------------ */

/** @type {Map<string, any>} */
const lookupCache = new Map();
let cacheDirty = false;

function loadCache() {
  if (!existsSync(CACHE_FILE)) return;
  try {
    const raw = readJson(CACHE_FILE);
    for (const [k, v] of Object.entries(raw)) lookupCache.set(k, v);
    console.log(`  onbellek: ${lookupCache.size} kayit yuklendi`);
  } catch (err) {
    // Onbellek gercekten harcanabilir - sifirdan doldururuz, ama sebebi soyle.
    console.warn('  ! onbellek okunamadi, sifirdan baslaniyor:', err.message);
  }
}

async function flushCache() {
  if (!cacheDirty) return;
  cacheDirty = false;
  try {
    await mkdir(CACHE_DIR, { recursive: true });
    await writeFile(CACHE_FILE, JSON.stringify(Object.fromEntries(lookupCache)), 'utf8');
  } catch (err) {
    console.warn('onbellek yazilamadi:', err.message);
  }
}
setInterval(() => { flushCache(); }, 15_000).unref();

/* ------------------------------------------------------------------ */
/* Yardimcilar                                                         */
/* ------------------------------------------------------------------ */

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Access-Control-Allow-Origin': '*',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

async function fetchJson(url, timeoutMs = 9000) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const r = await fetch(url, {
      signal: ctl.signal,
      headers: {
        // iTunes bazen User-Agent'siz istekleri throttle'liyor.
        'User-Agent': 'Musicmyn/1.0 (local game client)',
        'Accept': 'application/json,text/javascript,*/*',
      },
    });
    const text = await r.text();
    if (!r.ok) return { ok: false, status: r.status, error: text.slice(0, 300) };
    try {
      return { ok: true, data: JSON.parse(text) };
    } catch {
      return { ok: false, status: 502, error: 'gecersiz JSON' };
    }
  } catch (err) {
    return { ok: false, status: 504, error: String(err && err.message || err) };
  } finally {
    clearTimeout(timer);
  }
}

/* ------------------------------------------------------------------ */
/* Skor tablosu                                                        */
/* ------------------------------------------------------------------ */

/**
 * Kayitlar diskte tutulur. Kimlik dogrulamasi icin istemcinin Spotify erisim
 * jetonunu aliyoruz, Spotify'a sorup kullanici kimligini ogreniyoruz ve
 * JETONU SAKLAMIYORUZ - yalnizca id + goruntulenen ad diske yaziliyor.
 * Boylece baskasinin adiyla skor gonderilemiyor.
 */
let board = { runs: [] };
let boardDirty = false;

/** BOM'lu dosyalar JSON.parse'i patlatir; bazi editorler/kabuklar BOM ekliyor. */
function readJson(file) {
  return JSON.parse(readFileSync(file, 'utf8').replace(/^﻿/, ''));
}

function loadBoard() {
  if (!existsSync(BOARD_FILE)) return;
  try {
    const raw = readJson(BOARD_FILE);
    if (raw && Array.isArray(raw.runs)) board = raw;
    console.log(`  skor tablosu: ${board.runs.length} kayit`);
  } catch (err) {
    // Sessizce yutmak skor tablosunu fark edilmeden sifirlar. Bozuk dosyayi
    // silmiyoruz - yanina yedekleyip haber veriyoruz.
    console.error('  ! skor tablosu okunamadi:', err.message);
    try {
      renameSync(BOARD_FILE, BOARD_FILE + '.corrupt');
      console.error('  ! bozuk dosya ' + BOARD_FILE + '.corrupt olarak saklandi');
    } catch { /* yeniden adlandirilamadiysa da devam */ }
  }
}

async function flushBoard() {
  if (!boardDirty) return;
  boardDirty = false;
  try {
    await mkdir(DATA_DIR, { recursive: true });
    // Once gecici dosyaya yaz, sonra tasi: yarida kesilen yazma bozuk dosya birakmasin.
    const tmp = BOARD_FILE + '.tmp';
    await writeFile(tmp, JSON.stringify(board), 'utf8');
    await rename(tmp, BOARD_FILE);
  } catch (err) {
    console.warn('skor tablosu yazilamadi:', err.message);
  }
}
setInterval(() => { flushBoard(); }, 5000).unref();

const lastSubmit = new Map();   // uid -> zaman damgasi (basit hiz siniri)

async function verifySpotifyToken(token) {
  if (!token || typeof token !== 'string' || token.length < 20 || token.length > 2000) return null;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 8000);
  try {
    const r = await fetch('https://api.spotify.com/v1/me', {
      headers: { Authorization: 'Bearer ' + token },
      signal: ctl.signal,
    });
    if (!r.ok) return null;
    const me = await r.json();
    if (!me || !me.id) return null;
    return { uid: String(me.id).slice(0, 64), name: String(me.display_name || me.id).slice(0, 48) };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function sanePayload(run) {
  if (!run || typeof run !== 'object') return null;
  const num = (v, lo, hi) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.max(lo, Math.min(hi, Math.round(n))) : lo;
  };
  const played = num(run.played, 0, 500);
  if (played < 1) return null;
  return {
    score: num(run.score, 0, 2_000_000),
    played,
    solved: Math.min(played, num(run.solved, 0, 500)),
    listenMs: num(run.listenMs, 0, 60 * 60 * 1000),
    elapsedMs: num(run.elapsedMs, 0, 24 * 60 * 60 * 1000),
    pool: String(run.pool || '').slice(0, 60),
    clipStart: ['start', 'hook', 'random'].includes(run.clipStart) ? run.clipStart : 'hook',
    firstClipMs: num(run.firstClipMs, 10, 60000),
  };
}

async function readBody(req, limit = 32 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(new Error('govde cok buyuk')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); }
      catch { reject(new Error('gecersiz JSON')); }
    });
    req.on('error', reject);
  });
}

async function apiSubmitScore(req, res) {
  let body;
  try { body = await readBody(req); } catch (e) { return sendJson(res, 400, { error: e.message }); }

  const who = await verifySpotifyToken(body.token);
  if (!who) return sendJson(res, 401, { error: 'Spotify dogrulamasi basarisiz' });

  const run = sanePayload(body.run);
  if (!run) return sendJson(res, 400, { error: 'gecersiz run verisi' });

  const now = Date.now();
  const prev = lastSubmit.get(who.uid) || 0;
  if (now - prev < 3000) return sendJson(res, 429, { error: 'cok sik gonderim' });
  lastSubmit.set(who.uid, now);

  const entry = { uid: who.uid, name: who.name, ...run, ts: now };
  board.runs.push(entry);
  // Sinirsiz buyumesin: en yeni 20.000 kaydi tut.
  if (board.runs.length > 20000) board.runs = board.runs.slice(-20000);
  boardDirty = true;

  sendJson(res, 200, { ok: true, entry, rank: rankOf(entry, 'all') });
}

function windowStart(scope) {
  const d = new Date();
  if (scope === 'today') { d.setHours(0, 0, 0, 0); return d.getTime(); }
  if (scope === 'week') return Date.now() - 7 * 24 * 3600 * 1000;
  return 0;
}

/** Her kullanicinin o pencerede aldigi EN IYI run'i sirali dondurur. */
function topList(scope, limit = 100) {
  const from = windowStart(scope);
  const best = new Map();
  for (const r of board.runs) {
    if (r.ts < from) continue;
    const cur = best.get(r.uid);
    if (!cur || r.score > cur.score) best.set(r.uid, r);
  }
  return Array.from(best.values()).sort((a, b) => b.score - a.score).slice(0, limit);
}

function rankOf(entry, scope) {
  const list = topList(scope, 100000);
  const i = list.findIndex((r) => r.uid === entry.uid);
  return i < 0 ? null : i + 1;
}

function apiLeaderboard(url, res) {
  const scope = ['all', 'week', 'today'].includes(url.searchParams.get('scope'))
    ? url.searchParams.get('scope') : 'all';
  const uid = url.searchParams.get('uid');
  const list = topList(scope, 100);
  const payload = {
    scope,
    total: list.length,
    entries: list.map((r, i) => ({
      rank: i + 1, name: r.name, uid: r.uid, score: r.score,
      solved: r.solved, played: r.played, pool: r.pool,
      listenMs: r.listenMs, elapsedMs: r.elapsedMs, ts: r.ts, clipStart: r.clipStart,
    })),
  };
  if (uid) {
    const full = topList(scope, 100000);
    const i = full.findIndex((r) => r.uid === uid);
    payload.you = i < 0 ? null : { rank: i + 1, ...full[i] };
  }
  sendJson(res, 200, payload);
}

/* ------------------------------------------------------------------ */
/* API uclari                                                          */
/* ------------------------------------------------------------------ */

/** iTunes Search API - 30sn onizleme baglantisi doner. Anahtar gerektirmez. */
async function apiItunes(url, res) {
  const term = (url.searchParams.get('term') || '').trim();
  if (!term) return sendJson(res, 400, { error: 'term gerekli' });
  const limit = Math.min(25, Number(url.searchParams.get('limit') || 15));
  const country = url.searchParams.get('country') || 'US';
  const key = `it:${country}:${limit}:${term.toLowerCase()}`;

  if (lookupCache.has(key)) return sendJson(res, 200, { cached: true, results: lookupCache.get(key) });

  const api = `https://itunes.apple.com/search?term=${encodeURIComponent(term)}` +
    `&entity=song&media=music&limit=${limit}&country=${encodeURIComponent(country)}`;
  const out = await fetchJson(api);
  if (!out.ok) return sendJson(res, 200, { results: [], error: out.error });

  const results = (out.data.results || []).map((r) => ({
    id: 'it' + r.trackId,
    title: r.trackName,
    artist: r.artistName,
    album: r.collectionName,
    durationMs: r.trackTimeMillis || 0,
    preview: r.previewUrl || null,
    art: (r.artworkUrl100 || '').replace('100x100', '400x400') || null,
    year: r.releaseDate ? Number(String(r.releaseDate).slice(0, 4)) : null,
    // Tur, Spotify'in KAPATTIGI tek veri (sanatci nesnesinden `genres` alani
    // tamamen kaldirildi - 2026-08'de olculdu). iTunes bunu bedavaya veriyor
    // ve zaten bu cagriyi onizleme icin yapiyoruz; alani dusurmek kayipti.
    genre: r.primaryGenreName || null,
  })).filter((r) => r.preview);

  lookupCache.set(key, results);
  cacheDirty = true;
  sendJson(res, 200, { results });
}

/**
 * Sanatci turu - "Albumunu Yap" modunun tur roundlari icin.
 *
 * NEDEN AYRI BIR UC: Spotify'in sanatci nesnesinden `genres` alani tamamen
 * kaldirildi (2026-08 olcumu: /artists/{id} bile yalnizca id/name/images/uri
 * donuyor, toplu /artists?ids= ise 403). Yani tur bilgisi Spotify'dan hicbir
 * sekilde alinamiyor.
 *
 * iTunes'un `entity=musicArtist` aramasi sanatci basina TEK cagriyla
 * `primaryGenreName` veriyor ve olculdu ki sarki bazli aramadan daha isabetli:
 * "SICKO MODE" sarki aramasi Dubstep (karaoke/remix eslesmesi), sanatci aramasi
 * Hip-Hop/Rap doner. Ezhel'de de ayni fark var.
 *
 * Sonuc kalici onbellege yaziliyor (turler degismez), yani ikinci istek 0 ag.
 */
async function apiGenre(url, res) {
  const artist = (url.searchParams.get('artist') || '').trim();
  if (!artist) return sendJson(res, 400, { error: 'artist gerekli' });
  const key = `ag:${artist.toLowerCase()}`;
  if (lookupCache.has(key)) return sendJson(res, 200, { cached: true, ...lookupCache.get(key) });

  const api = `https://itunes.apple.com/search?term=${encodeURIComponent(artist)}` +
    `&entity=musicArtist&limit=5`;
  const out = await fetchJson(api);

  /* Basarisizligi ONBELLEKLEMIYORUZ: gecici bir hata sanatciyi kalici olarak
   * "tursuz" isaretlerse o sanatci bir daha hic tur roundlarina giremez.
   *
   * OLCULDU 2026-08-17: iTunes yogun kullanimdan sonra **403 + BOS GOVDE**
   * donduruyor (Retry-After yok). Yani 403 burada "boyle bir sanatci yok"
   * DEGIL "bizi kistiler" demek. Ikisini karistirmak felaket olurdu: istemci
   * 90 istegi bosa harcayip kullanicinin tum turlerini bos isaretlerdi.
   * `throttled` bayragi istemciye taramayi HEMEN kesmesini soyluyor. */
  if (!out.ok) {
    const throttled = out.status === 403 || out.status === 429;
    return sendJson(res, 200, {
      artist, genre: null, throttled,
      status: out.status || 0,
      error: out.error || (throttled ? 'iTunes kisitlamasi' : ''),
    });
  }

  const items = out.data.results || [];
  // Tam ad eslesmesini tercih et: "Drake" aramasi "Drake Bell" de dondurebilir.
  const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim();
  const want = norm(artist);
  const exact = items.find((r) => norm(r.artistName) === want);
  const best = exact || items[0] || null;

  const value = {
    artist,
    genre: (best && best.primaryGenreName) || null,
    matched: (best && best.artistName) || null,
    exact: !!exact,
  };
  if (value.genre) { lookupCache.set(key, value); cacheDirty = true; }
  sendJson(res, 200, value);
}

/** Deezer arama - iTunes bulamazsa ikinci sans. Yine 30sn onizleme. */
async function apiDeezer(url, res) {
  const q = (url.searchParams.get('q') || '').trim();
  if (!q) return sendJson(res, 400, { error: 'q gerekli' });
  const key = `dz:${q.toLowerCase()}`;
  if (lookupCache.has(key)) return sendJson(res, 200, { cached: true, results: lookupCache.get(key) });

  const out = await fetchJson(`https://api.deezer.com/search?q=${encodeURIComponent(q)}&limit=12`);
  if (!out.ok) return sendJson(res, 200, { results: [], error: out.error });

  const results = (out.data.data || []).map((r) => ({
    id: 'dz' + r.id,
    title: r.title,
    artist: r.artist && r.artist.name,
    album: r.album && r.album.title,
    durationMs: (r.duration || 0) * 1000,
    preview: r.preview || null,
    art: (r.album && (r.album.cover_big || r.album.cover_medium)) || null,
    year: null,
  })).filter((r) => r.preview);

  lookupCache.set(key, results);
  cacheDirty = true;
  sendJson(res, 200, { results });
}

// Ses proxy'si icin izin verilen sunucular. Acik proxy olmasin diye beyaz liste.
const AUDIO_HOSTS = [
  /(^|\.)mzstatic\.com$/i,
  /(^|\.)itunes\.apple\.com$/i,
  /(^|\.)apple\.com$/i,
  /(^|\.)dzcdn\.net$/i,
  /(^|\.)deezer\.com$/i,
  /(^|\.)sndcdn\.com$/i,
  /(^|\.)scdn\.co$/i,
];

/** Onizleme sesini ayni origin'e tasir; boylece decodeAudioData ile ornek-hassas kesebiliriz. */
async function apiAudio(url, res) {
  const target = url.searchParams.get('u');
  if (!target) return sendJson(res, 400, { error: 'u gerekli' });
  let parsed;
  try { parsed = new URL(target); } catch { return sendJson(res, 400, { error: 'gecersiz url' }); }
  if (parsed.protocol !== 'https:' || !AUDIO_HOSTS.some((re) => re.test(parsed.hostname))) {
    return sendJson(res, 403, { error: 'izin verilmeyen sunucu: ' + parsed.hostname });
  }
  try {
    const upstream = await fetch(parsed.href, { headers: { 'User-Agent': 'Musicmyn/1.0' } });
    if (!upstream.ok || !upstream.body) return sendJson(res, 502, { error: 'kaynak hatasi ' + upstream.status });
    res.writeHead(200, {
      'Content-Type': upstream.headers.get('content-type') || 'audio/mp4',
      'Access-Control-Allow-Origin': '*',
      // Onizlemeler degismez; tarayici bir kere indirsin yeter.
      'Cache-Control': 'public, max-age=604800, immutable',
    });
    const reader = upstream.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!res.write(Buffer.from(value))) {
        await new Promise((r) => res.once('drain', r));
      }
    }
    res.end();
  } catch (err) {
    if (!res.headersSent) sendJson(res, 502, { error: String(err.message || err) });
    else res.end();
  }
}

/* ------------------------------------------------------------------ */
/* Statik dosyalar                                                     */
/* ------------------------------------------------------------------ */

async function serveStatic(pathname, res) {
  // Dizin disina cikma girisimlerini engelle.
  const unsafe = decodeURIComponent(pathname).replace(/\\/g, '/');
  const full = resolve(ROOT, '.' + (unsafe.startsWith('/') ? unsafe : '/' + unsafe));
  if (!full.startsWith(ROOT.endsWith(sep) ? ROOT : ROOT + sep) && full !== resolve(ROOT)) {
    res.writeHead(403).end('Forbidden');
    return;
  }
  try {
    const buf = await readFile(full);
    res.writeHead(200, {
      'Content-Type': MIME[extname(full).toLowerCase()] || 'application/octet-stream',
      'Content-Length': buf.length,
      // Gelistirme sirasinda tarayicinin eski dosyayi tutmasi en can sikici hata kaynagi.
      'Cache-Control': 'no-cache',
    });
    res.end(buf);
    return true;
  } catch {
    return false;
  }
}

/* ------------------------------------------------------------------ */

// Gelistirme koprusu: yalnizca loopback'te acilir, yayinda kendini kapatir.
const devBridge = createDevBridge({ dataDir: DATA_DIR, host: HOST, port: PORT });

const server = createServer(async (req, res) => {
  const url = new URL(req.url, `http://${HOST}:${PORT}`);
  const p = url.pathname;

  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': '*',
      'Access-Control-Allow-Methods': 'GET,OPTIONS',
    }).end();
    return;
  }

  try {
    if (p.startsWith('/api/dev/') && await devBridge(p, url, req, res, sendJson)) return;
    if (p === '/api/itunes') return await apiItunes(url, res);
    if (p === '/api/deezer') return await apiDeezer(url, res);
    if (p === '/api/genre') return await apiGenre(url, res);
    if (p === '/api/audio') return await apiAudio(url, res);
    if (p === '/api/leaderboard') return apiLeaderboard(url, res);
    if (p === '/api/score' && req.method === 'POST') return await apiSubmitScore(req, res);
    if (p === '/api/ping') return sendJson(res, 200, { ok: true, name: 'musicmyn', port: PORT });
    if (p === '/api/config') return sendJson(res, 200, { spotifyClientId: PUBLIC_CLIENT_ID });

    if (p === '/' || p === '') {
      await serveStatic('/index.html', res);
      return;
    }
    const served = await serveStatic(p, res);
    if (served) return;

    // Uzantisi olmayan yollar (/callback gibi) uygulamaya dusualim - SPA davranisi.
    if (!extname(p)) {
      await serveStatic('/index.html', res);
      return;
    }
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('404 - bulunamadi: ' + p);
  } catch (err) {
    console.error('istek hatasi', p, err);
    if (!res.headersSent) res.writeHead(500).end('sunucu hatasi');
    else res.end();
  }
});

loadCache();
loadBoard();
server.listen(PORT, HOST, () => {
  // 0.0.0.0 "her arayuz" demek, tarayiciya yazilacak bir adres degil. Yayinda
  // gercek adresi platform verir; PUBLIC_URL ile bildirilebilir.
  const base = (HOST === '0.0.0.0' || HOST === '::')
    ? (process.env.PUBLIC_URL || `http://<sunucu-adresi>:${PORT}`)
    : `http://${HOST}:${PORT}`;
  console.log('');
  console.log('  ♫  Musicmyn calisiyor');
  console.log('  ' + '-'.repeat(46));
  console.log(`  Dinleniyor  :  ${HOST}:${PORT}`);
  console.log(`  Oyun        :  ${base}`);
  console.log(`  Redirect URI:  ${base}/callback   <-- Spotify panelinde bunu ekle`);
  console.log('  ' + '-'.repeat(46));
  console.log('  Kapatmak icin Ctrl+C');
  console.log('');
});

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, async () => { await flushCache(); await flushBoard(); process.exit(0); });
}
