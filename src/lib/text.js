/**
 * Metin normalizasyonu.
 *
 * Buradaki en kritik is Turkce: kullanici "sarki" yazip "Şarkı"yi bulabilmeli,
 * "ISTANBUL" yazip "İstanbul"u bulabilmeli. Bunun icin butun i/ı/İ/I ailesini
 * tek bir 'i' harfine indiriyoruz; aksi halde arama sessizce bos doner.
 */

// NFD ayrimindan sonra geriye kalan birlestirici isaretler (ş -> s + cedilla vb.)
const COMBINING = /[̀-ͯ]/g;

// NFD ile cozulmeyen ozel harfler.
const SPECIAL = {
  'ı': 'i', 'İ': 'i', 'ø': 'o', 'Ø': 'o', 'ß': 'ss', 'æ': 'ae', 'Æ': 'ae',
  'œ': 'oe', 'Œ': 'oe', 'đ': 'd', 'Đ': 'd', 'ð': 'd', 'þ': 'th', 'ł': 'l', 'Ł': 'l',
};

// Sarki adlarinda sik gecen "harf yerine sembol" oyunlari.
const SYMBOL = {
  '&': ' and ', '+': ' and ', '$': 's', '@': 'a', '€': 'e', '£': 'l', '×': 'x',
  '¡': 'i', '!': '', '?': '', '.': ' ', ',': ' ', ';': ' ', ':': ' ',
  '’': '', "'": '', '‘': '', '"': '', '“': '', '”': '', '`': '',
};

const foldCache = new Map();

/**
 * Karsilastirma/arama icin metni sadelestirir.
 * "Şımarık (Kiss Kiss)" -> "simarik kiss kiss"
 */
export function fold(input) {
  if (!input) return '';
  const hit = foldCache.get(input);
  if (hit !== undefined) return hit;

  let s = String(input);
  let out = '';
  for (const ch of s) {
    if (SPECIAL[ch] !== undefined) { out += SPECIAL[ch]; continue; }
    if (SYMBOL[ch] !== undefined) { out += SYMBOL[ch]; continue; }
    out += ch;
  }
  out = out
    .toLowerCase()
    .normalize('NFD')
    .replace(COMBINING, '')
    // 'İ'.toLowerCase() bazi motorlarda i + birlestirici nokta uretir; ustteki
    // replace onu zaten temizliyor. Kalan her sey icin son bir tur:
    .replace(/ı/g, 'i')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (foldCache.size > 20000) foldCache.clear();
  foldCache.set(input, out);
  return out;
}

/* Parantez/tire icindeki "surum" bilgisini atan kaliplar. */
const NOISE_WORDS =
  'remaster(?:ed)?|remastered\\s*\\d{2,4}|\\d{2,4}\\s*remaster(?:ed)?|radio\\s*edit|single\\s*version|' +
  'album\\s*version|extended(?:\\s*(?:mix|version))?|original\\s*mix|club\\s*mix|edit|mono|stereo|' +
  'live(?:\\s*(?:version|at .*|from .*))?|acoustic(?:\\s*version)?|instrumental|karaoke|' +
  'deluxe(?:\\s*edition)?|bonus\\s*track|explicit|clean|demo|reprise|' +
  'anniversary(?:\\s*edition)?|expanded(?:\\s*edition)?|digital\\s*remaster|' +
  'feat\\.?.*|ft\\.?.*|featuring.*|with\\s+[^)\\]]+|' +
  'from\\s+["“].*|soundtrack.*|ost|' +
  'free\\s*(?:dl|download)|out\\s*now|premiere|buy\\s*=?\\s*free\\s*download';

const PAREN_NOISE = new RegExp(`[\\(\\[]\\s*(?:${NOISE_WORDS})\\s*[\\)\\]]`, 'gi');
const DASH_NOISE = new RegExp(`\\s[-–—]\\s*(?:${NOISE_WORDS})\\s*$`, 'i');
const TRAIL_FEAT = /\s*[\(\[]?\s*(?:feat\.?|ft\.?|featuring|w\/)\s+[^)\]]*[\)\]]?\s*$/i;

/**
 * "Bohemian Rhapsody - Remastered 2011" -> "Bohemian Rhapsody"
 * Ekrandaki baslik degismez; yalnizca eslestirme icin kullanilir.
 */
export function cleanTitle(title) {
  if (!title) return '';
  let s = String(title);
  let prev;
  do {
    prev = s;
    s = s.replace(PAREN_NOISE, ' ').replace(DASH_NOISE, '').trim();
  } while (s !== prev && s.length);
  s = s.replace(TRAIL_FEAT, '').trim();
  // SoundCloud basliklarindaki "Artist - Title" kaliplarindaki fazlaliklar
  s = s.replace(/\s*[\|·•]\s*.*$/, '').trim();
  return s || String(title).trim();
}

/**
 * SoundCloud gibi kaynaklar basligi "Sanatci - Parca" olarak verir.
 * Ayrilabiliyorsa ikiye boler.
 */
export function splitArtistTitle(raw) {
  const s = String(raw || '').trim();
  const m = s.match(/^(.{2,40}?)\s+[-–—]\s+(.{2,})$/);
  if (m) return { artist: m[1].trim(), title: m[2].trim() };
  return { artist: '', title: s };
}

export function tokens(folded) {
  if (!folded) return [];
  return folded.split(' ').filter(Boolean);
}

/** Kelime bas harfleri: "bohemian rhapsody" -> "br" */
export function initials(folded) {
  return tokens(folded).map((t) => t[0]).join('');
}

/**
 * Iki sarkinin "ayni sarki" olup olmadigi.
 * Ayni calma listesinde remaster/duplicate kayitlar bulundugunda oyuncunun
 * "yanlis" kopyayi secmesi haksizlik olur; o yuzden temizlenmis basliga bakiyoruz.
 */
export function sameTitle(a, b) {
  return fold(cleanTitle(a)) === fold(cleanTitle(b));
}

/** Sanatci listelerinin kesisimi var mi (ana sanatci yeterli). */
export function sharesArtist(listA, listB) {
  const A = new Set((listA || []).map((x) => fold(x)).filter(Boolean));
  return (listB || []).some((x) => A.has(fold(x)));
}

/** 0..1 arasi benzerlik - onizleme eslestirmede kullaniliyor. */
export function similarity(a, b) {
  const x = fold(a), y = fold(b);
  if (!x || !y) return 0;
  if (x === y) return 1;
  const dist = levenshtein(x, y, Math.ceil(Math.max(x.length, y.length) * 0.5));
  if (dist < 0) return 0;
  return 1 - dist / Math.max(x.length, y.length);
}

/** Siniri asinca erken cikan Levenshtein. */
export function levenshtein(a, b, max = Infinity) {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > max) return -1;
  const n = b.length;
  let prev = new Array(n + 1);
  let cur = new Array(n + 1);
  for (let j = 0; j <= n; j++) prev[j] = j;
  for (let i = 1; i <= a.length; i++) {
    cur[0] = i;
    let rowMin = cur[0];
    const ca = a.charCodeAt(i - 1);
    for (let j = 1; j <= n; j++) {
      const cost = ca === b.charCodeAt(j - 1) ? 0 : 1;
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
      if (cur[j] < rowMin) rowMin = cur[j];
    }
    if (rowMin > max) return -1;
    const t = prev; prev = cur; cur = t;
  }
  const d = prev[n];
  return d > max ? -1 : d;
}

/** Sure/sayi bicimleme yardimcilari */
export function fmtClip(ms) {
  if (ms < 1000) return (ms / 1000).toFixed(1).replace(/\.0$/, '') + 's';
  const s = ms / 1000;
  return (Number.isInteger(s) ? s : s.toFixed(1)) + 's';
}

/** 8.4s / 1:23 - dil bagimsiz. */
export function fmtDuration(ms) {
  const s = Math.max(0, ms) / 1000;
  if (s < 60) return (s < 10 ? s.toFixed(1) : s.toFixed(0)) + 's';
  const m = Math.floor(s / 60);
  return m + ':' + String(Math.round(s % 60)).padStart(2, '0');
}

export function fmtTime(ms) {
  const total = Math.max(0, Math.round(ms / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}
