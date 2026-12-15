/**
 * "Albumunu Yap" - 10 roundluk albüm dizme modunun mantigi.
 *
 * Oyun degil kuratorluk: her round bir konu basligi verir (Acilis, Rap, R&B,
 * Tur harmani, Zaman kapsulu...), kullanicinin kendi Spotify havuzundan o
 * basliga uyan adaylar rastgele gelir, kullanici birini secer. 10 round = 10
 * parcalik albüm.
 *
 * ================== HANGI SINYALLERLE CALISIYOR ==================
 * 2026-08-17 olcumu: Spotify parca nesnesinden `popularity`, sanatci
 * nesnesinden `genres`/`popularity`/`followers` KALDIRILDI (bkz. genres.js).
 * Yani "populer/az bilinen" ayrimi API'den gelmiyor. Elimizde kalan nesnel
 * alanlar bunlar - roundlar sadece bunlarin uzerine kuruldu:
 *
 *   trackNo / albumTracks  albumun kacinci parcasi  -> Acilis, Kapanis, Derin kesit
 *   year                   yayin yili               -> Zaman kapsulu, Yeni kan
 *   durationMs             sure                     -> Ara nefes, Kapanis
 *   albumType              album/single/compilation -> Derin kesit
 *   artists.length         konuk sanatci sayisi     -> Konuk
 *   addedAt                kutuphaneye eklenme      -> Yeni kan  (yalniz Begenilenler'de)
 *   bucket                 iTunes turu (genres.js)  -> tur roundlari, Tur harmani
 *
 * Roundlar iki cinse ayriliyor ve bu AYRIM BILINCLI:
 *   SUZGECLI round - gercek bir sinyale dayanir (yukaridaki alanlar).
 *   ACIK round     - suzgec yok, yalnizca bir konu basligi ("Zirve"). Havuzdan
 *                    genis rastgele cekim yapar. Uydurma bir "populerlik"
 *                    puani icat etmek yerine durustce zevke birakiyoruz.
 */

import { hashSeed, rngFrom } from '../lib/store.js';
import * as store from '../lib/store.js';
import { PLAYABLE_BUCKETS, bucketHistogram } from '../sources/genres.js';

export const ROUND_COUNT = 10;

/** Bir roundun konu basligini hak etmesi icin gereken en az aday sayisi. */
const MIN_CANDIDATES = 5;
/** Ekranda gosterilen aday sayisi (carousel kutusu sayisi). */
export const CANDIDATES_SHOWN = 5;
/** Rastgeleligin cekildigi ust pencere: en uygun N adayin icinden secilir. */
const TOP_WINDOW = 42;

const DAY = 24 * 3600 * 1000;

/* =========================================================================
   Round katalogu
   ====================================================================== */

/**
 * score(track, c) -> sayi (buyuk = daha uygun) veya null (uygun degil)
 * c = { medianYear, currentYear, now, pickedBuckets:Set, bucketCount:Map }
 */
const ROUND_TYPES = {
  /* --- albumun iskeleti --- */

  intro: {
    icon: 'play',
    filtered: true,
    score(tr) {
      let s = 0;
      if (/\b(intro|prelude|opening|prologue|giris)\b/i.test(tr.title)) s += 5;
      if (tr.trackNo === 1) s += 3;
      if (tr.albumType === 'album') s += 1.2;
      if (tr.durationMs && tr.durationMs < 200000) s += 0.8;
      return s >= 1.5 ? s : null;
    },
  },

  outro: {
    icon: 'music',
    filtered: true,
    score(tr) {
      let s = 0;
      if (/\b(outro|finale|closer|closing|epilogue|son|final)\b/i.test(tr.title)) s += 5;
      if (tr.trackNo && tr.albumTracks && tr.albumTracks >= 5 && tr.trackNo === tr.albumTracks) s += 3;
      // Uzun parcalar kapanis olarak iyi durur.
      if (tr.durationMs > 260000) s += 1.2;
      return s >= 1 ? s : null;
    },
  },

  interlude: {
    icon: 'music',
    filtered: true,
    score(tr) {
      if (!tr.durationMs || tr.durationMs > 165000) return null;
      let s = (165000 - tr.durationMs) / 30000;
      if (/\b(interlude|skit|ara)\b/i.test(tr.title)) s += 5;
      return s;
    },
  },

  /* --- iliskiler ve zaman --- */

  feature: {
    icon: 'mic',
    filtered: true,
    score(tr) {
      const n = (tr.artists || []).length;
      if (n < 2) return null;
      // Baslikta da feat. yaziyorsa gercek bir isbirligi olma ihtimali yuksek.
      return n + (/feat\.?|ft\.?|with\b/i.test(tr.title) ? 1 : 0);
    },
  },

  throwback: {
    icon: 'refresh',
    filtered: true,
    score(tr, c) {
      if (!tr.year) return null;
      const cut = c.medianYear - 6;
      if (tr.year > cut) return null;
      return cut - tr.year + 1;      // eski = yuksek
    },
  },

  fresh: {
    icon: 'heart',
    filtered: true,
    score(tr, c) {
      let s = 0;
      // Kutuphaneye yakin zamanda eklenmis olmasi en guclu "yeni" sinyali.
      // (Spotify'in recently-played ucu izin listemizde olmadigi icin 403.)
      if (tr.addedAt && c.now - tr.addedAt < 150 * DAY) {
        s += 3 + (150 * DAY - (c.now - tr.addedAt)) / (150 * DAY);
      }
      if (tr.year && tr.year >= c.currentYear - 1) s += 2;
      return s > 0 ? s : null;
    },
  },

  deepcut: {
    icon: 'package',
    filtered: true,
    score(tr, c) {
      // "Derin kesit" = bir albumun ortasindaki, single olarak cikmamis parca.
      // popularity gitti, o yuzden bunu albumun SEKLINDEN cikariyoruz.
      if (tr.albumType !== 'album') return null;
      if (!tr.albumTracks || tr.albumTracks < 8) return null;
      if (tr.trackNo && tr.trackNo <= 2) return null;
      let s = Math.min(tr.albumTracks, 20) / 4;
      if (tr.trackNo && tr.trackNo >= 7) s += 1.5;
      // Uzun suredir kutuphanede duran parcalar daha "derin".
      if (tr.addedAt && c.now - tr.addedAt > 365 * DAY) s += 1;
      return s;
    },
  },

  /* --- tur harmani: albumde HENUZ olmayan bir tur --- */

  blend: {
    icon: 'shuffle',
    filtered: true,
    needsGenre: true,
    score(tr, c) {
      const b = tr.bucket;
      if (!b || !PLAYABLE_BUCKETS.includes(b)) return null;
      if (c.pickedBuckets.has(b)) return null;
      // Havuzda gercek bir varligi olan turleri tercih et; 2 sarkilik bir tur
      // "harman" degil kaza olur.
      const n = c.bucketCount.get(b) || 0;
      return n >= 8 ? 3 : n >= 4 ? 1.5 : 0.4;
    },
  },

  /* --- ACIK roundlar: suzgec yok, yalnizca konu basligi ---
     Uydurma bir populerlik puani icat etmemek icin kasitli olarak genis. */

  peak: {
    icon: 'trophy',
    filtered: false,
    open: true,
    score(tr) {
      // Tek sinyal: "single seklinde" parcalar zirve icin biraz daha uygun.
      let s = 1;
      if (tr.durationMs >= 140000 && tr.durationMs <= 280000) s += 0.6;
      if (tr.albumType === 'single') s += 0.4;
      return s;
    },
  },

  /* Bu dortu de ACIK: uygulama hangi sarkinin "sakin" ya da "dokunakli"
     oldugunu BILMIYOR ve bilmedigini iddia etmiyor. Bunlar suzgec degil
     kullaniciya sorulan kuratoryel sorular - cevabi yalnizca o verebilir.
     Uydurma bir "enerji" puani hesaplamaktansa durustce soruyoruz.
     (Spotify Audio Features ucu Kasim 2024'te kapatildi; olsaydi bunlar
     gercek suzgec olabilirdi.) */
  calm: { icon: 'volume', filtered: false, open: true, score() { return 1; } },
  nightdrive: { icon: 'music', filtered: false, open: true, score() { return 1; } },
  singalong: { icon: 'mic', filtered: false, open: true, score() { return 1; } },
  personal: { icon: 'heart', filtered: false, open: true, score() { return 1; } },

  wildcard: {
    icon: 'shuffle',
    filtered: false,
    open: true,
    score() { return 1; },
  },
};

/** Suzgeci olmayan, yalnizca konu soran roundlar - bos yuvalari bunlar doldurur. */
const OPEN_BRIEFS = ['peak', 'calm', 'nightdrive', 'singalong', 'personal'];

/** Tur roundlari katalogda tek tek durmuyor - kovadan uretiliyor. */
function genreRoundType(bucket) {
  return {
    icon: 'music',
    filtered: true,
    needsGenre: true,
    bucket,
    score(tr) {
      return tr.bucket === bucket ? 1 : null;
    },
  };
}

export function roundTypeDef(round) {
  if (round.kind === 'genre') return genreRoundType(round.bucket);
  return ROUND_TYPES[round.kind] || ROUND_TYPES.wildcard;
}

/* =========================================================================
   Havuz istatistikleri
   ====================================================================== */

export function poolStats(tracks) {
  const years = tracks.map((t) => t.year).filter((y) => typeof y === 'number' && y > 1900).sort((a, b) => a - b);
  const medianYear = years.length ? years[Math.floor(years.length / 2)] : new Date().getFullYear();
  const hist = bucketHistogram(tracks);
  const bucketCount = new Map(hist.map((r) => [r.bucket, r.n]));
  const artists = new Set(tracks.map((t) => (t.artists && t.artists[0]) || t.artist || '').filter(Boolean));
  return {
    total: tracks.length,
    years,
    medianYear,
    minYear: years[0] || null,
    maxYear: years[years.length - 1] || null,
    hist,
    bucketCount,
    artistCount: artists.size,
    classified: tracks.filter((t) => t.bucket && t.bucket !== 'other').length,
  };
}

/* =========================================================================
   Round dizisi - albüm yayina gore, ama KUTUPHANEYE UYARLI
   ====================================================================== */

/**
 * Sablon: her yuvanin tercih sirasi. 'GENRE' yer tutucusu, kullanicinin en
 * buyuk turlerinden biriyle doldurulur (yani rap dinleyen birine rap roundu,
 * arabesk dinleyen birine arabesk roundu gelir).
 *
 * 1 ve 10 sabit (acilis/kapanis) cunku albüm yayinini onlar kurar.
 */
/**
 * Sablon. Her yuva bir TERCIH ZINCIRI: ilk uygun olan kazanir.
 *
 * Zincirler bilincli olarak DERIN. Sig birakildiginda (ilk surumde oyleydi)
 * dar bir kutuphanede - ornegin tek sanatci kaynaginda - alti yuva birden
 * "Serbest"e dusuyordu ve modun vaat ettigi albüm yayini kayboluyordu.
 * Olculdu: tek turlu havuzda 4, tursuz havuzda 6 "Serbest" round.
 *
 * 'GENRE' = kullanicinin en buyuk turlerinden biri (rap dinleyene rap roundu).
 * 'OPEN'  = suzgeci olmayan kuratoryel bir soru (Zirve, En sakin an...).
 *           Yuvayi "Serbest" diye bosa yazmak yerine anlamli bir soru sorar.
 *
 * 1. ve 10. yuva YAPISAL: albumun acilisi ve kapanisi. Aday azligi bu iki
 * basligi DUSURMEZ; suzgec genisletilir ama baslik kalir - yoksa "album
 * dizmek" hissi bozulur.
 */
const ARC = [
  ['intro'],
  ['peak', 'OPEN'],
  ['GENRE', 'feature', 'OPEN'],
  ['feature', 'fresh', 'GENRE', 'OPEN'],
  ['GENRE', 'deepcut', 'fresh', 'OPEN'],
  ['blend', 'GENRE', 'OPEN'],
  ['throwback', 'deepcut', 'OPEN'],
  ['deepcut', 'fresh', 'throwback', 'OPEN'],
  ['interlude', 'GENRE', 'fresh', 'OPEN'],
  ['outro'],
];

/** Aday azligi bu yuvalarin basligini dusurmez. */
const STRUCTURAL = new Set(['intro', 'outro']);

/**
 * 10 roundu planlar. Havuz ne olursa olsun 10 round HER ZAMAN olusur ve
 * hicbir round bos kalmaz.
 */
export function planRounds(tracks, seedStr) {
  const stats = poolStats(tracks);
  const rnd = rngFrom(hashSeed(String(seedStr || 'album')));

  // Kullanicinin gercekten dinledigi turler, buyukten kucuge.
  const genreQueue = stats.hist
    .filter((r) => PLAYABLE_BUCKETS.includes(r.bucket) && r.n >= MIN_CANDIDATES)
    .map((r) => r.bucket);

  // Acik brifingleri tohumlanmis sirayla dagit.
  const openQueue = OPEN_BRIEFS.slice();
  for (let i = openQueue.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [openQueue[i], openQueue[j]] = [openQueue[j], openQueue[i]];
  }
  // Ayni soruyu iki kez sormamak icin: once HEPSI tukensin, sonra bastan.
  // Bu sayac olmadan 'peak' iki kez cikiyordu (biri sablonda dogrudan yazili,
  // biri kuyruktan) - olculdu.
  const usedOpen = new Set();
  const nextOpen = () => {
    let pick = openQueue.find((k) => !usedOpen.has(k));
    if (!pick) { usedOpen.clear(); pick = openQueue[0]; }
    usedOpen.add(pick);
    return pick;
  };

  const rounds = [];
  const usedKinds = new Set();
  const usedBuckets = new Set();

  // Uygunluk denemesi durum gerektirdigi icin (blend albumde olmayan turu
  // arar) planlama sirasinda BOS bir durumla bakiyoruz: bu, "en iyi durumda
  // kac aday var" sorusunu sorar. Round sirasinda gercek durumla tekrar
  // hesaplanir ve gerekirse candidatesFor kendi icinde genisletir.
  const probeCtx = makeCtx(stats, { pickedBuckets: new Set(), picks: [] });

  for (const prefs of ARC) {
    let chosen = null;

    for (const pref of prefs) {
      if (pref === 'GENRE') {
        const bucket = genreQueue.find((b) => !usedBuckets.has(b));
        if (!bucket) continue;
        const round = { kind: 'genre', bucket };
        if (countEligible(tracks, round, probeCtx) >= MIN_CANDIDATES) {
          usedBuckets.add(bucket);
          chosen = round;
          break;
        }
        continue;
      }
      if (pref === 'OPEN') {
        // Acik roundlarin suzgeci olmadigi icin aday sayisi kontrolu gereksiz;
        // havuzda sarki varsa her zaman doluyorlar.
        chosen = { kind: nextOpen() };
        break;
      }
      if (usedKinds.has(pref)) continue;
      const round = { kind: pref };
      if (countEligible(tracks, round, probeCtx) >= MIN_CANDIDATES) {
        usedKinds.add(pref);
        // Sablonda dogrudan yazili acik roundlar da kuyrukta "kullanildi"
        // sayilmali, yoksa ayni soru bir daha sorulur.
        if (OPEN_BRIEFS.includes(pref)) usedOpen.add(pref);
        chosen = round;
        break;
      }
    }

    // Yapisal yuvalar (acilis/kapanis) aday az olsa da basligini korur:
    // candidatesFor suzgeci genisletir ve arayuz bunu kullaniciya soyler.
    if (!chosen && STRUCTURAL.has(prefs[0])) chosen = { kind: prefs[0] };
    if (!chosen) chosen = { kind: 'wildcard' };
    // Her round kendi tohumunu tasir: "yenile" tusu tohumu ilerletir, ama
    // ayni round tekrar cizildiginde ayni adaylar gelir (arayuz yeniden
    // cizildiginde kartlarin degismemesi icin sart).
    chosen.seed = Math.floor(rnd() * 0xFFFFFFFF) >>> 0;
    rounds.push(chosen);
  }

  return { rounds, stats };
}

function makeCtx(stats, state) {
  return {
    medianYear: stats.medianYear,
    currentYear: new Date().getFullYear(),
    now: Date.now(),
    bucketCount: stats.bucketCount,
    pickedBuckets: state.pickedBuckets || new Set(),
  };
}

export function roundContext(stats, picks) {
  return makeCtx(stats, {
    pickedBuckets: new Set(picks.map((p) => p && p.bucket).filter(Boolean)),
    picks,
  });
}

function countEligible(tracks, round, ctx) {
  const def = roundTypeDef(round);
  let n = 0;
  for (const tr of tracks) {
    if (def.score(tr, ctx) !== null) { n++; if (n >= MIN_CANDIDATES) return n; }
  }
  return n;
}

/* =========================================================================
   Aday secimi
   ====================================================================== */

/**
 * Bir round icin aday listesi.
 *
 * Yontem: uygun olanlari puanla, en iyi TOP_WINDOW tanesini al, ICINDEN
 * tohumlanmis rastgele secim yap. Boylece adaylar hem konuya uygun hem de
 * kullanicinin istedigi gibi "rastgele" olur - hep ayni 5 sarki gelmez.
 *
 * @param {number} shuffleRound "Yenile" sayaci; her artis yeni bir 5'li verir.
 * @returns {{tracks:Array, pool:number, degraded:boolean}}
 */
export function candidatesFor(round, tracks, ctx, usedIds, shuffleRound = 0) {
  const def = roundTypeDef(round);
  const scored = [];
  for (const tr of tracks) {
    if (usedIds.has(tr.id)) continue;
    const s = def.score(tr, ctx);
    if (s === null) continue;
    scored.push({ tr, s });
  }

  // Konu basligina uyan aday kalmadiysa roundu duserek de olsa devam et -
  // kullaniciyi bos bir ekranla birakmak en kotu sonuc.
  let degraded = false;
  if (scored.length < 2) {
    degraded = true;
    const wild = ROUND_TYPES.wildcard;
    for (const tr of tracks) {
      if (usedIds.has(tr.id)) continue;
      scored.push({ tr, s: wild.score(tr, ctx) });
    }
  }

  scored.sort((a, b) => b.s - a.s);
  const window = scored.slice(0, Math.max(CANDIDATES_SHOWN, Math.min(TOP_WINDOW, scored.length)));

  const rnd = rngFrom((round.seed ^ Math.imul(shuffleRound + 1, 0x9E3779B1)) >>> 0);
  const idx = window.map((_, i) => i);
  for (let i = idx.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [idx[i], idx[j]] = [idx[j], idx[i]];
  }

  return {
    tracks: idx.slice(0, CANDIDATES_SHOWN).map((i) => window[i].tr),
    pool: scored.length,
    degraded,
  };
}

/* =========================================================================
   Albüm profili  (puan degil - karakter)
   ====================================================================== */

/**
 * Bitmis albumun aynasi. Bilincli olarak PUAN VERMEZ: kullanici yaratici bir
 * secim yapti, onu dogru/yanlisa indirgemek modun amacina aykiri. Bunun
 * yerine olculebilir olgular + o olgulardan turetilmis kisa bir not.
 */
export function albumProfile(picks, stats) {
  const list = picks.filter(Boolean);
  if (!list.length) return null;

  const totalMs = list.reduce((n, t) => n + (t.durationMs || 0), 0);

  // Baskin tur
  const counts = new Map();
  for (const t of list) {
    const b = t.bucket && t.bucket !== 'other' ? t.bucket : null;
    if (b) counts.set(b, (counts.get(b) || 0) + 1);
  }
  const ranked = Array.from(counts, ([bucket, n]) => ({ bucket, n })).sort((a, b) => b.n - a.n);
  const dominant = ranked[0] || null;
  const known = Array.from(counts.values()).reduce((a, b) => a + b, 0);
  const dominantShare = dominant && known ? dominant.n / known : 0;

  // Yil araligi
  const years = list.map((t) => t.year).filter((y) => typeof y === 'number' && y > 1900);
  const minYear = years.length ? Math.min(...years) : null;
  const maxYear = years.length ? Math.max(...years) : null;
  const avgYear = years.length ? Math.round(years.reduce((a, b) => a + b, 0) / years.length) : null;
  const spread = minYear && maxYear ? maxYear - minYear : 0;

  // En cesur secim: albumun geri kalanina EN AZ benzeyen parca.
  // Uzaklik = tur farki + yil farki (normalize) + tekil tur olmasi.
  let boldest = null;
  let boldScore = -1;
  list.forEach((t, i) => {
    let d = 0;
    if (dominant && t.bucket && t.bucket !== dominant.bucket) d += 2;
    if (t.bucket && counts.get(t.bucket) === 1) d += 1.5;
    if (avgYear && t.year) d += Math.min(3, Math.abs(t.year - avgYear) / 8);
    if (d > boldScore) { boldScore = d; boldest = { track: t, index: i }; }
  });

  const distinctBuckets = counts.size;
  const distinctArtists = new Set(list.map((t) => (t.artists && t.artists[0]) || t.artist)).size;

  return {
    trackCount: list.length,
    totalMs,
    dominant: dominant ? dominant.bucket : null,
    dominantShare,
    distinctBuckets,
    distinctArtists,
    minYear, maxYear, avgYear, spread,
    boldest,
    // Karakter etiketleri ve not, i18n'e bagli oldugu icin arayuzde uretiliyor;
    // burada yalnizca hangi kurallarin tuttugunu bildiriyoruz.
    traits: traitsOf({ dominant: dominant && dominant.bucket, dominantShare, spread, distinctBuckets, avgYear, totalMs, list }),
  };
}

/**
 * Karakter etiketleri - hepsi olculebilir bir olguya bagli.
 * Bos laf uretmemek icin kural yoksa etiket de yok.
 */
function traitsOf(f) {
  const out = [];
  const avgLen = f.list.length ? f.totalMs / f.list.length : 0;

  if (f.dominantShare >= 0.6) out.push('focused');
  else if (f.distinctBuckets >= 5) out.push('eclectic');

  if (f.spread >= 25) out.push('archival');
  else if (f.spread <= 6) out.push('snapshot');

  if (avgLen <= 175000) out.push('brisk');
  else if (avgLen >= 260000) out.push('expansive');

  if (f.dominant === 'rnb' || f.dominant === 'jazz') out.push('nocturnal');
  if (f.dominant === 'rap') out.push('driving');
  if (f.dominant === 'electronic') out.push('kinetic');
  if (f.dominant === 'rock' || f.dominant === 'metal') out.push('abrasive');
  if (f.dominant === 'arabesk' || f.dominant === 'folk') out.push('rooted');

  return out;
}

/* =========================================================================
   Kalicilik
   ====================================================================== */

const HISTORY_KEY = 'album:history';
const DRAFT_KEY = 'album:draft';
const HISTORY_MAX = 24;

/** Kaydedilen albumde tum parca nesnesini tutmuyoruz - yalnizca gosterilecek alanlar. */
function slimTrack(t, roundKind, roundBucket) {
  return {
    id: t.id,
    title: t.title,
    artist: t.artist,
    artists: t.artists,
    art: t.art,
    year: t.year || null,
    genre: t.genre || null,
    bucket: t.bucket || null,
    durationMs: t.durationMs || 0,
    uri: t.uri || null,
    spotifyUrl: t.spotifyUrl || null,
    roundKind,
    roundBucket: roundBucket || null,
  };
}

export function saveAlbum(album) {
  const list = store.get(HISTORY_KEY, []) || [];
  const rec = {
    id: album.id,
    at: album.at || Date.now(),
    name: album.name,
    sourceName: album.sourceName || '',
    tracks: album.picks.map((t, i) => slimTrack(t, album.rounds[i] && album.rounds[i].kind, album.rounds[i] && album.rounds[i].bucket)),
    profile: album.profile,
  };
  const next = [rec, ...list.filter((a) => a && a.id !== rec.id)].slice(0, HISTORY_MAX);
  store.set(HISTORY_KEY, next);
  return rec;
}

export function albumHistory() {
  const list = store.get(HISTORY_KEY, []) || [];
  return Array.isArray(list) ? list.filter((a) => a && a.id && Array.isArray(a.tracks)) : [];
}

export function deleteAlbum(id) {
  store.set(HISTORY_KEY, albumHistory().filter((a) => a.id !== id));
}

/**
 * Yarim kalmis albüm. Sayfa yenilenince 7 roundluk emegin ucmasi kabul
 * edilemez; havuzun KENDISINI degil yalnizca secimleri ve kaynagi sakliyoruz
 * (havuz yeniden yuklenir).
 */
export function saveDraft(draft) {
  store.set(DRAFT_KEY, draft);
}
export function readDraft() {
  const d = store.get(DRAFT_KEY, null);
  if (!d || !Array.isArray(d.picks) || !d.source) return null;
  // Bir gunden eski yarim albümü teklif etmek rahatsiz edici olur.
  if (Date.now() - (d.at || 0) > 2 * DAY) return null;
  return d;
}
export function clearDraft() {
  store.del(DRAFT_KEY);
}
