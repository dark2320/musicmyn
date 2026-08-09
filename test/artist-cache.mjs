/**
 * Sanatci katalogu onbellegi - jeton GEREKTIRMEZ, agi hic kullanmaz.
 * Calistir: node test/artist-cache.mjs
 */
import { webcrypto } from 'node:crypto';

const mem = new Map();
const base = {
  getItem: (k) => (mem.has(k) ? mem.get(k) : null),
  setItem: (k, v) => mem.set(k, String(v)),
  removeItem: (k) => mem.delete(k),
};
globalThis.localStorage = new Proxy(base, {
  ownKeys: () => [...mem.keys()],
  getOwnPropertyDescriptor: () => ({ enumerable: true, configurable: true }),
});
globalThis.sessionStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.location = { hostname: 'example.com', origin: 'https://example.com' };
globalThis.window = { addEventListener() {}, dispatchEvent() {} };
if (!globalThis.crypto) Object.defineProperty(globalThis, 'crypto', { value: webcrypto });

// Herhangi bir ag cagrisi TEST HATASI - onbellek yolu ag kullanmamali.
let netCalls = 0;
globalThis.fetch = async () => { netCalls++; throw new Error('BEKLENMEYEN AG ISTEGI'); };

const store = await import('../src/lib/store.js');
const sp = await import('../src/sources/spotifyApi.js');

let fail = 0;
const check = (n, c, e = '') => { console.log((c ? 'GECTI ' : 'KALDI ') + n + (e ? '   ' + e : '')); if (!c) fail++; };

const mk = (i) => ({
  id: 'id' + i, uri: 'spotify:track:id' + i, title: 'Sarki ' + i,
  artists: ['Test'], artist: 'Test', album: 'A', art: null,
  durationMs: 1000, popularity: 50, isrc: null, spotifyUrl: '', source: 'spotify',
});
const tracks = Array.from({ length: 120 }, (_, i) => mk(i));

// 1) Taze onbellek okunuyor ve ag'a hic gidilmiyor
store.set('cache:artist:ART1', { at: Date.now(), tracks });
const got = await sp.artistTracks('ART1', 'Test');
check('onbellekten okundu', got.length === 120, `${got.length} sarki`);
check('onbellek isaretli', got.fromCache === true);
check('ag istegi yok', netCalls === 0, `${netCalls} istek`);

// 2) noCache onbellegi atlar (ag'a gitmeye calisir -> hata)
let threw = false;
try { await sp.artistTracks('ART1', 'Test', null, { noCache: true }); } catch { threw = true; }
check('noCache onbellegi atliyor', threw);

// 3) Suresi dolmus onbellek kullanilmiyor
netCalls = 0;
store.set('cache:artist:ART2', { at: Date.now() - 8 * 24 * 3600 * 1000, tracks });
let threw2 = false;
try { await sp.artistTracks('ART2', 'Test'); } catch { threw2 = true; }
check('eskimis onbellek reddedildi', threw2);

// 4) feat varyanti ayri anahtar
netCalls = 0;
let threw3 = false;
try { await sp.artistTracks('ART1', 'Test', null, { includeFeatures: true }); } catch { threw3 = true; }
check('feat varyanti ayri saklaniyor', threw3);

console.log(fail ? `\n${fail} TEST KALDI` : '\nTUM ONBELLEK TESTLERI GECTI');
process.exit(fail ? 1 : 0);
