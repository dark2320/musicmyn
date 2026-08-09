/**
 * CANLI Spotify testi - gercek jetonla, gercek uygulama koduyla.
 *
 * Neden bu var: 403/limit hatalarinin hepsi Spotify'in davranisindan geliyordu,
 * taklit (mock) bir testte hicbiri gorunmez. Bu betik `src/sources/spotifyApi.js`
 * modulunun TA KENDISINI Node'da calistirir - tarayici API'leri shim'lenir,
 * jeton `.data/devsession.json`dan (dev koprusu) okunur.
 *
 * Once tarayicida uygulamayi bir kez ac (jeton aynalansin), sonra:
 *   node test/live-spotify.mjs
 *   node test/live-spotify.mjs <playlist-baglantisi-veya-id> <Sanatci1> <Sanatci2>
 */

import { readFileSync } from 'node:fs';
import { webcrypto } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const session = JSON.parse(readFileSync(join(ROOT, '.data', 'devsession.json'), 'utf8'));

/* ---------- tarayici shim'leri (import'lardan ONCE kurulmali) ---------- */

const mem = new Map();
globalThis.localStorage = {
  getItem: (k) => (mem.has(k) ? mem.get(k) : null),
  setItem: (k, v) => mem.set(k, String(v)),
  removeItem: (k) => mem.delete(k),
  get length() { return mem.size; },
  key: (i) => [...mem.keys()][i],
};
// store.js `Object.keys(localStorage)` kullaniyor - anahtarlari da gorunur yap.
globalThis.localStorage = new Proxy(globalThis.localStorage, {
  ownKeys: () => [...mem.keys()],
  getOwnPropertyDescriptor: () => ({ enumerable: true, configurable: true }),
});
globalThis.sessionStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.location = { hostname: '127.0.0.1', origin: 'http://127.0.0.1:5173', href: 'http://127.0.0.1:5173/' };
globalThis.window = { addEventListener() {}, dispatchEvent() {} };
if (!globalThis.crypto) Object.defineProperty(globalThis, 'crypto', { value: webcrypto });
globalThis.btoa = (s) => Buffer.from(s, 'binary').toString('base64');

mem.set('musicmyn:spotify:token', JSON.stringify({
  access_token: session.access_token,
  refresh_token: session.refresh_token,
  expires_at: session.expires_at,
  scope: session.scope,
}));
mem.set('musicmyn:spotify:profile', JSON.stringify(session.profile || {}));
mem.set('musicmyn:settings', JSON.stringify({ spotifyClientId: session.client_id }));

const sp = await import('../src/sources/spotifyApi.js');

/* ------------------------------ kosum ------------------------------ */

let failed = 0;
let skipped = 0;
const check = (name, cond, extra = '') => {
  console.log(`${cond ? 'GECTI ' : 'KALDI '} ${name}${extra ? '   ' + extra : ''}`);
  if (!cond) failed++;
};
const skip = (name, why) => { console.log(`ATLANDI ${name}   ${why}`); skipped++; };

/** Bir ucun gunluk kotasi bitmis mi? Bitmisse test KALDI degil ATLANDI olmali. */
async function quotaOut(fn) {
  try { await fn(); return false; } catch (err) { return !!err.quota; }
}

const args = process.argv.slice(2);
const playlistArg = args[0] || 'https://open.spotify.com/playlist/7ePsLYi5pmS3nFO1lacxHM';
const artistNames = args.length > 1 ? args.slice(1) : ['Drake', 'Tarkan', 'Daft Punk'];

console.log('=== hesap ===');
const profile = await sp.me();
console.log(`${profile.display_name} (${profile.id}) · ${profile.country} · ${profile.product}\n`);

console.log('=== calma listesi ===');
const plId = sp.parsePlaylistId(playlistArg);
check('baglanti cozuldu', !!plId, plId || '');
const meta = await sp.playlistMetaSafe(plId);
console.log(`  "${meta.name}" · sahibi ${meta.owner} · Spotify'a gore ${meta.count} parca`);
check('liste metasi geldi', !!meta.name && !meta.error);
check('parca sayisi biliniyor', typeof meta.count === 'number', String(meta.count));

const t0 = Date.now();
const plTracks = await sp.playlistTracks(plId);
console.log(`  cekilen: ${plTracks.length} parca (${Date.now() - t0}ms)`);
console.log('  ornek:', plTracks.slice(0, 3).map((t) => `${t.artist} — ${t.title}`));
check('liste parcalari cekildi (403 YOK)', plTracks.length > 0);
// Tekilleştirme ve podcast/yerel eleme sonrasi sayinin toplama YAKIN olmasi beklenir.
check('sayi Spotify toplamiyla tutarli',
  meta.count === null || plTracks.length >= Math.floor(meta.count * 0.8),
  `${plTracks.length} / ${meta.count}`);
check('parcalarin alanlari dolu',
  plTracks.every((t) => t.id && t.title && t.artists.length && t.uri.startsWith('spotify:track:')));

console.log('\n=== kendi listelerim ===');
const mine = await sp.myPlaylists();
console.log(`  ${mine.length} liste`);
check('listeler geldi', mine.length > 0);
check('hedef liste aralarinda', mine.some((p) => p.id === plId));
console.log('  ilk 3:', mine.slice(0, 3).map((p) => `${p.name} (${p.count === null ? '?' : p.count})`));

console.log('\n=== sanatcilar ===');
// /search kotasi bitmisse sanatci modu bugun zaten calisamaz; testi
// "KALDI" saymak yaniltici olur - regresyon degil, gunluk kota.
const searchDead = await quotaOut(() => sp.searchArtists('queen'));
if (searchDead) console.log('  ! /search gunluk kotasi dolu - sanatci testleri atlaniyor (yarin tekrar dene)');

for (const name of artistNames) {
  if (searchDead) { skip(`${name}: katalog`, '/search kotasi dolu'); continue; }
  const found = await sp.searchArtists(name);
  const a = found.find((x) => x.name.toLowerCase() === name.toLowerCase()) || found[0];
  if (!a) { check(`${name}: sanatci bulundu`, false); continue; }
  const ts = Date.now();
  let scanned = 0;
  // Onbellegi atla: test her seferinde GERCEK cekimi olcmeli.
  const tracks = await sp.artistTracks(a.id, a.name, (n, step) => { if (step) scanned = step.total; }, { noCache: true });
  if (tracks.degraded && tracks.length < 100) {
    skip(`${a.name}: katalog`, `kota kisitli, ${tracks.length} sarki geldi`);
    continue;
  }
  console.log(`  ${a.name}: ${tracks.length} sarki · ${scanned} album tarandi · ${((Date.now() - ts) / 1000).toFixed(1)}s`
    + (tracks.partialErrors ? ` · ${tracks.partialErrors} kismi hata` : ''));
  console.log('    ornek:', tracks.slice(0, 3).map((t) => t.title));
  // Esik 100: bu boyutta sanatcilarda album yolu da arama yolu da 280+ veriyor.
  // Eski hatali kod 2-5 sarki getiriyordu, yani esik regresyonu yakalar.
  check(`${a.name}: katalog anlamli buyuklukte`, tracks.length >= 100, `${tracks.length} sarki`);
  check(`${a.name}: hepsi ana sanatciya ait`,
    tracks.every((t) => t.artists[0].toLowerCase() === a.name.toLowerCase()));
  check(`${a.name}: tekrar yok`, new Set(tracks.map((t) => t.id)).size === tracks.length);
}

console.log('\n=== eski uc gercekten kapali mi (regresyonun kok nedeni) ===');
let legacyStatus = 0;
try { await sp.api(`/playlists/${plId}/tracks`, { params: { limit: 1 }, retry: 0 }); } catch (e) { legacyStatus = e.status; }
console.log(`  /playlists/{id}/tracks -> ${legacyStatus || 200}`);
check('yeni uc kullanilmasa oyun kirilirdi (eski uc 403)', legacyStatus === 403 || legacyStatus === 404,
  legacyStatus === 0 ? 'eski uc yeniden acilmis - yedek yol zaten var' : '');

console.log(`\n${failed ? failed + ' TEST KALDI' : 'TUM TESTLER GECTI'}${skipped ? `  (${skipped} atlandi - gunluk kota)` : ''}`);
process.exit(failed ? 1 : 0);
