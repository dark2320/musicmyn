/**
 * Havuza ozel arama motoru.
 *
 * Tasarim kararlari:
 *  - Dizin YALNIZCA o anki havuzun sarkilarindan kurulur. Oyunda cikma ihtimali
 *    olmayan hicbir sarki onerilerde gorunmez (istenen davranis buydu).
 *  - Her tus vurusunda tum havuz taranir; 5.000 parcada bile <1ms suruyor cunku
 *    tum katmanlar startsWith/indexOf gibi ucuz islemler.
 *  - Pahali olan tek katman bulanik (typo toleransli) eslestirme; o da yalnizca
 *    ucuz katmanlar yeterince sonuc uretemezse ve harf-maskesi on elemesini
 *    gecen adaylar icin calisir.
 */

import { fold, cleanTitle, tokens, initials } from './text.js';

/* --- harf maskesi: 26 harf + rakam biti; ucuz on eleme icin --- */
function charMask(s) {
  let m = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c >= 97 && c <= 122) m |= 1 << (c - 97);
    else if (c >= 48 && c <= 57) m |= 1 << 26;
  }
  return m;
}

/** Kac bit 1 - "sorgudaki kac farkli harf kayitta hic yok" hesabi icin. */
function popcount(x) {
  x -= (x >> 1) & 0x55555555;
  x = (x & 0x33333333) + ((x >> 2) & 0x33333333);
  x = (x + (x >> 4)) & 0x0f0f0f0f;
  return (x * 0x01010101) >> 24;
}

export function buildIndex(trackList) {
  const entries = new Array(trackList.length);
  for (let i = 0; i < trackList.length; i++) {
    const t = trackList[i];
    const fTitle = fold(cleanTitle(t.title));
    const fFull = fold(t.title);
    const artistStr = (t.artists && t.artists.length ? t.artists.join(' ') : t.artist) || '';
    const fArtist = fold(artistStr);
    const fAlbum = fold(cleanTitle(t.album || ''));
    const fAll = (fTitle + ' ' + fArtist).trim();
    const tTitle = tokens(fTitle);
    const tArtist = tokens(fArtist);
    const tAlbum = tokens(fAlbum);
    entries[i] = {
      i,
      track: t,
      fTitle, fFull, fArtist, fAlbum, fAll,
      tTitle, tArtist, tAlbum,
      // Kelime eslestirmede album da aranir; sirasi onemli - puanlama
      // hangi bolgeye dustugune gore bonus/ceza veriyor.
      tAll: tTitle.concat(tArtist, tAlbum),
      nT: tTitle.length,
      nA: tArtist.length,
      init: initials(fTitle),
      initA: initials(fArtist),
      // Maskeye album de dahil, yoksa album aramalari on elemeye takilir.
      mask: charMask(fAll + ' ' + fAlbum),
      pop: typeof t.popularity === 'number' ? t.popularity : 40,
      len: fTitle.length || 60,
    };
  }
  return { entries, size: entries.length };
}

/* --------------------------- puanlama --------------------------- */

/**
 * Coklu kelime eslestirme: sorgudaki HER kelime, kaydin herhangi bir
 * kelimesinin basiyla eslesmeli. "queen bohem" ve "bohem queen" ayni sonucu verir.
 */
function tokenAndScore(e, qTokens) {
  let total = 0;
  let hitTitleOrArtist = false;
  let hitAlbum = false;
  const used = new Set();
  for (let qi = 0; qi < qTokens.length; qi++) {
    const q = qTokens[qi];
    let best = -1, bestIdx = -1;
    for (let ti = 0; ti < e.tAll.length; ti++) {
      if (used.has(ti)) continue;
      const tok = e.tAll[ti];
      let sc = -1;
      if (tok === q) sc = 100;
      else if (tok.startsWith(q)) sc = 70 - Math.min(20, tok.length - q.length);
      else if (q.length >= 3 && tok.includes(q)) sc = 30;
      if (sc > best) { best = sc; bestIdx = ti; }
    }
    if (best < 0) return -1;             // bir kelime bile eslesmiyorsa eleme
    used.add(bestIdx);
    // Baslikta eslesenler > sanatcida eslesenler > albumde eslesenler.
    const inAlbum = bestIdx >= e.nT + e.nA;
    if (inAlbum) hitAlbum = true; else hitTitleOrArtist = true;
    const zone = bestIdx < e.nT ? 15 : inAlbum ? -12 : 0;
    total += best + zone;
  }
  // Eslesme yalnizca album adindan geldiyse arayuz bunu belirtsin.
  if (hitAlbum && !hitTitleOrArtist) lastViaAlbum = true;
  // Kaydin ne kadarini kapladigimiz onemli: "love" -> "Love" > "Love Story ..."
  // Album kelimelerini paydaya katmiyoruz; uzun album adlari puani bogmasin.
  const coverage = used.size / Math.max(1, e.nT + e.nA);
  return Math.round(total + Math.min(1, coverage) * 120);
}

/**
 * fzf benzeri altdizi eslestirme; bitisik eslesmeler ve kelime baslari odullendirilir.
 *
 * Kalite esikleri onemli: saf altdizi eslestirme cok gevsektir - yeterince uzun
 * bir metinde "zzz" gibi anlamsiz bir sorgu bile harfleri dagimik olarak bulur.
 * Bu yuzden en az 3 harflik BITISIK bir blok ve makul bir yayilim sarti kosuyoruz.
 */
function subsequenceScore(hay, needle) {
  let hi = 0, score = 0, streak = 0, firstIdx = -1, bestRun = 1, run = 1;
  for (let ni = 0; ni < needle.length; ni++) {
    const found = hay.indexOf(needle[ni], hi);
    if (found < 0) return -1;
    if (firstIdx < 0) firstIdx = found;
    if (found === hi && ni > 0) {
      streak++; run++; score += 12 + streak * 4;
      if (run > bestRun) bestRun = run;
    } else {
      streak = 0; run = 1; score += 4;
    }
    if (found === 0 || hay[found - 1] === ' ') score += 10;   // kelime basi
    hi = found + 1;
  }
  const span = hi - firstIdx;
  const minRun = needle.length <= 3 ? needle.length : 3;
  if (bestRun < minRun) return -1;
  if (span > needle.length * 2 + 6) return -1;
  return Math.max(0, Math.round(score - span * 0.6 - firstIdx * 0.5));
}

/**
 * Yazim hatasi toleransi: sorgudan en fazla `budget` harf silerek eslestirmeyi dener.
 * Yalnizca 5+ harfli sorgularda ve kalan sorgu en az 4 harf kalacak sekilde -
 * aksi halde "xkcd" gibi cop sorgular bir harf atilinca her seye uyar.
 */
function tolerantScore(hay, needle, budget) {
  const direct = subsequenceScore(hay, needle);
  if (direct >= 0) return direct;
  if (budget <= 0 || needle.length < 5) return -1;
  for (let skip = 0; skip < needle.length; skip++) {
    const trimmed = needle.slice(0, skip) + needle.slice(skip + 1);
    if (trimmed.length < 4) continue;
    const s = tolerantScore(hay, trimmed, budget - 1);
    if (s >= 0) return Math.max(0, s - 220);   // hata basina agir ceza
  }
  return -1;
}

/**
 * scoreEntry, eslesmenin albumden gelip gelmedigini bu degiskenle bildirir.
 * Her kayit icin nesne dondurmemek adina (tus basina binlerce cagri) tek
 * baslikli calisma ortaminda paylasilan bir bayrak kullaniliyor; deger
 * cagrinin hemen ardindan okunur.
 */
let lastViaAlbum = false;

function scoreEntry(e, q, qTokens) {
  lastViaAlbum = false;

  // 1) tam eslesme
  if (e.fTitle === q) return 20000 + e.pop;
  if (e.fAll === q) return 19000 + e.pop;
  if (e.fAlbum && e.fAlbum === q) { lastViaAlbum = true; return 9500 + e.pop; }

  // 2) bastan eslesme
  if (e.fTitle.startsWith(q)) return 14000 - e.len + e.pop;
  if (e.fFull.startsWith(q)) return 13200 + e.pop;
  if (e.fArtist.startsWith(q)) return 12000 - e.fArtist.length + e.pop;
  if (e.fAll.startsWith(q)) return 11500 + e.pop;

  // 3) kelime basindan eslesme
  for (let i = 1; i < e.tTitle.length; i++) {
    if (e.tTitle[i].startsWith(q)) return 10000 - i * 60 - e.len + e.pop;
  }
  for (let i = 1; i < e.tArtist.length; i++) {
    if (e.tArtist[i].startsWith(q)) return 8600 - i * 60 + e.pop;
  }

  // 3b) album adindan eslesme - "albumun adini yazinca o albumun sarkilari gelsin"
  if (e.fAlbum) {
    if (e.fAlbum.startsWith(q)) { lastViaAlbum = true; return 7300 + e.pop * 0.3; }
    for (let i = 1; i < e.tAlbum.length; i++) {
      if (e.tAlbum[i].startsWith(q)) { lastViaAlbum = true; return 6500 - i * 40 + e.pop * 0.3; }
    }
  }

  // 4) coklu kelime (sirasiz) eslestirme - gunluk kullanimdaki en degerli katman
  if (qTokens.length > 1) {
    const s = tokenAndScore(e, qTokens);
    if (s >= 0) return 6000 + s + e.pop * 0.4;
  }

  // 5) icinde gecme
  const idx = e.fTitle.indexOf(q);
  if (idx > 0) return 4500 - idx * 6 + e.pop * 0.4;
  const idxA = e.fArtist.indexOf(q);
  if (idxA > 0) return 3800 - idxA * 6 + e.pop * 0.4;
  const idxF = e.fFull.indexOf(q);
  if (idxF > 0) return 3400 - idxF * 6;
  if (e.fAlbum && q.length >= 3) {
    const idxAl = e.fAlbum.indexOf(q);
    if (idxAl > 0) { lastViaAlbum = true; return 3200 - idxAl * 6; }
  }

  // 6) bas harfler: "br" -> Bohemian Rhapsody
  if (q.length >= 2 && q.length <= 6) {
    if (e.init.startsWith(q)) return 3000 + e.pop * 0.3;
    if (e.initA.startsWith(q)) return 2700;
  }

  // 7) tek kelimeli sorgu icin de sirasiz eslestirmeyi dene
  if (qTokens.length === 1) {
    const s = tokenAndScore(e, qTokens);
    if (s >= 0) return 2400 + s;
  }

  return -1;
}

/**
 * @param {{entries:Array}} index
 * @param {string} query
 * @param {number} limit
 * @returns {Array<{track:Object, score:number}>}
 */
export function search(index, query, limit = 8) {
  const q = fold(query);
  if (!q) return [];
  const qTokens = tokens(q);
  const qMask = charMask(q);
  const entries = index.entries;
  const hits = [];

  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    if ((e.mask & qMask) !== qMask) continue;   // gerekli harflerin hepsi yoksa gec
    const s = scoreEntry(e, q, qTokens);
    if (s >= 0) hits.push({ e, s, album: lastViaAlbum });
  }

  // Ucuz katmanlar yeterli sonuc vermediyse bulanik eslestirmeye gec.
  // Iki asamali: once harf silmeden (ucuz), hala azsa harf silerek (pahali).
  // Boylece yavas yol yalnizca gercekten yazim hatasi olan sorgularda calisir.
  if (hits.length < limit && q.length >= 3) {
    const seen = new Set(hits.map((h) => h.e.i));
    const budgets = q.length >= 5 ? [0, 1] : [0];
    for (const budget of budgets) {
      if (hits.length >= limit) break;
      for (let i = 0; i < entries.length; i++) {
        const e = entries[i];
        if (seen.has(e.i)) continue;
        // Sorgudaki harflerden `budget`ten fazlasi kayitta hic gecmiyorsa
        // silme toleransiyla bile eslesemez. Tek bit islemiyle eleniyor -
        // pahali tolerantScore cagrisini binlerce kayittan kurtariyor.
        if (popcount(qMask & ~e.mask) > budget) continue;
        const s = tolerantScore(e.fAll, q, budget);
        if (s >= 0) { hits.push({ e, s: 500 + s, album: false }); seen.add(e.i); }
        if (hits.length > limit * 6) break;     // erken cik, siralamayi bozmaz
      }
    }
  }

  hits.sort((a, b) => (b.s - a.s) || (a.e.len - b.e.len) || (a.e.i - b.e.i));

  // Ayni sarkinin farkli kayitlarini (remaster/duplicate) tek satirda goster.
  const out = [];
  const dedupe = new Set();
  for (const h of hits) {
    const key = h.e.fTitle + '|' + (h.e.tArtist[0] || '');
    if (dedupe.has(key)) continue;
    dedupe.add(key);
    out.push({ track: h.e.track, score: h.s, entry: h.e, viaAlbum: !!h.album });
    if (out.length >= limit) break;
  }
  return out;
}

/**
 * Vurgulama icin eslesen araliklar. Sorgunun tamamini ve tek tek kelimelerini
 * metinde arar; bulunanlari birlestirir.
 */
export function highlight(text, query) {
  const f = fold(text);
  const q = fold(query);
  if (!q || !f) return [{ t: text, m: false }];

  // fold islemi karakter sayisini degistirebilir (ß -> ss, & -> " and ").
  // Guvenli olmasi icin vurgulamayi ham metin uzerinde, buyuk/kucuk harf
  // duyarsiz ve aksan duyarsiz basit bir tarama ile yapiyoruz.
  const parts = [q, ...tokens(q)].filter((p, i, a) => p && a.indexOf(p) === i);
  const marks = new Array(text.length).fill(false);
  const foldedChars = [...text].map((ch) => fold(ch));

  // ham indeks -> folded metin haritasi
  let acc = '';
  const posMap = [];
  for (let i = 0; i < foldedChars.length; i++) {
    for (let k = 0; k < foldedChars[i].length; k++) posMap.push(i);
    acc += foldedChars[i];
  }
  const flat = acc;

  for (const p of parts) {
    let from = 0;
    for (;;) {
      const at = flat.indexOf(p, from);
      if (at < 0) break;
      for (let k = at; k < at + p.length && k < posMap.length; k++) marks[posMap[k]] = true;
      from = at + 1;
    }
  }

  const out = [];
  let cur = '', curMark = marks[0] || false;
  for (let i = 0; i < text.length; i++) {
    if (!!marks[i] === curMark) cur += text[i];
    else { if (cur) out.push({ t: cur, m: curMark }); cur = text[i]; curMark = !!marks[i]; }
  }
  if (cur) out.push({ t: cur, m: curMark });
  return out.length ? out : [{ t: text, m: false }];
}
