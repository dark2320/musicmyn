/**
 * "Albumunu Yap" ekranlari.
 *
 * Akis:  kaynak -> hazirlik (tur taramasi) -> 10 round -> albüm karti
 *
 * Round ekraninin merkezinde YATAY BIR CAROUSEL var: o rounda uyan 5 aday
 * yan yana, adlari/sanatcilari/kapaklari acik. Bu bir tahmin oyunu DEGIL -
 * kullanici gordugu sarkilardan birini secip albumu diziyor. Her karttaki
 * cal dugmesi 15 saniyelik bir dinletme yapar.
 *
 * TASARIM NOTU: vurgu rengi (turuncu) burada YALNIZCA calan kartin cal
 * dugmesinde kullaniliyor. Albüm sirti, round sayaci ve profil kartlari notr
 * kaliyor - main.css'teki "vurgu = ses/puan" kurali (§7, 2. eleştiri turu,
 * bulgu 5) bu ekranda da gecerli.
 */

import { h, icon, mount, clear } from '../lib/dom.js';
import { t, lang } from '../i18n.js';
import { toast, confirmDialog } from './overlay.js';
import { settings } from '../config.js';
import { fold, fmtDuration } from '../lib/text.js';
import { hashSeed } from '../lib/store.js';
import * as sp from '../sources/spotifyApi.js';
import { indexGenres } from '../sources/genres.js';
import { player } from '../audio/player.js';
import { computeStart } from '../game/game.js';
import {
  ROUND_COUNT, CANDIDATES_SHOWN, planRounds, candidatesFor, roundContext,
  albumProfile, saveAlbum, albumHistory, deleteAlbum, roundTypeDef,
  saveDraft, readDraft, clearDraft,
} from '../game/album.js';

/** Albüm dizmek icin gereken en az havuz boyutu. 10 round + eleme payi. */
const MIN_POOL = 40;
/**
 * Tur taramasinda en fazla kac sanatci sorulur (istek sayisi = bu).
 *
 * OLCULDU 2026-08-17: iTunes yogun kullanimdan sonra 403 + bos govde ile
 * kisitliyor. 260 istek bu duvara carpiyordu. 90, kutuphanenin buyuk kismini
 * kapsamaya yetiyor (en cok sarkisi olan sanatcilar once taraniyor) ve
 * onbellek KALICI oldugu icin kapsama her oturumda birikiyor: ikinci albüm
 * 90 YENI sanatci daha tarar, birkac oturumda kutuphane tamamlanir.
 */
const MAX_SCAN_ARTISTS = 90;
/** Dinletme suresi. */
const AUDITION_MS = 15000;

let ctx = null;
let root = null;
let view = { name: 'source' };
let session = null;

/* Ses durumu. playToken kusak sayaci: eski dinletme yenisini bozmasin. */
let audio = { trackId: null, state: 'idle', token: 0 };
/* Tur taramasini iptal etmek icin (kullanici ekrandan cikarsa). */
let scanCancelled = false;

export function renderAlbum(container, context) {
  ctx = context;
  root = container;
  if (context && context.resetAlbumView) view = { name: 'source' };
  draw();
}

export function teardownAlbum() {
  scanCancelled = true;
  stopAudio();
  view = { name: 'source' };
  session = null;
}

function go(name, params = {}) {
  view = { name, ...params };
  draw();
}

function lang0(tr, en) {
  return settings().lang === 'en' ? en : tr;
}

function nf(n) {
  return new Intl.NumberFormat(lang() === 'en' ? 'en' : 'tr').format(n);
}

/** 0..1 -> "%40" (tr) / "40%" (en). Intl isareti dogru tarafa koyar. */
function pct(ratio) {
  return new Intl.NumberFormat(lang() === 'en' ? 'en' : 'tr', {
    style: 'percent', maximumFractionDigits: 0,
  }).format(ratio);
}

/* ============================ ortak parcalar ============================ */

function topbar(title, subtitle, onBack, extra) {
  return h('div.topbar',
    onBack ? (() => {
      const b = h('button.iconbtn', { type: 'button', 'aria-label': t('back') }, icon('back', 18));
      b.addEventListener('click', onBack);
      return b;
    })() : null,
    h('div.grow', h('h2', title), subtitle ? h('div.sub', h('span', subtitle)) : null),
    extra || null,
  );
}

function loading(text) {
  return h('div.loading-state', h('div.spinner'), h('div', text || t('loading')));
}

function chev() {
  const c = h('div.chev', icon('back', 16, true));
  c.querySelector('svg').style.transform = 'rotate(180deg)';
  return c;
}

function card({ ico, iconClass, thumb, round, title, desc, onClick }) {
  const el = h('button.card', { type: 'button' },
    thumb
      ? h('img.thumb' + (round ? '.round' : ''), { src: thumb, alt: '', loading: 'lazy' })
      : h('div.ico' + (iconClass ? '.' + iconClass : ''), icon(ico || 'music', 22)),
    h('div.body', h('div.title', title), desc ? h('div.desc', desc) : null),
    chev(),
  );
  if (onClick) el.addEventListener('click', onClick);
  return el;
}

/** Round basligi / aciklamasi - tur roundlari kovadan isim aliyor.
 *  Kova bilinmiyorsa (eski kayitli albüm) 'Serbest'e duser; t() bilinmeyen
 *  anahtarda anahtarin kendisini dondurdugu icin ekranda "arB_null" gorunurdu. */
function roundTitle(round) {
  if (!round) return '';
  if (round.kind === 'genre') return round.bucket ? t('arB_' + round.bucket) : t('arT_wildcard');
  return t('arT_' + round.kind);
}
function roundDesc(round) {
  if (!round) return '';
  if (round.kind === 'genre') {
    return round.bucket ? t('arD_genre', { g: t('arB_' + round.bucket) }) : t('arD_wildcard');
  }
  return t('arD_' + round.kind);
}

/* ================================ cizim ================================ */

function draw() {
  switch (view.name) {
    case 'source': return drawSource();
    case 'playlists': return drawPlaylists();
    case 'artists': return drawArtists();
    case 'prep': return drawPrep();
    case 'round': return drawRound();
    case 'done': return drawDone();
    case 'saved': return drawSavedAlbum();
    default: return drawSource();
  }
}

/* ---------------------------- kaynak secimi ---------------------------- */

function drawSource() {
  const screen = h('div.screen',
    topbar(t('albumMode'), null, () => ctx.go('home', { resetView: true })),
  );

  screen.appendChild(h('div.arintro',
    h('div.arintro-t', t('arSourceTitle')),
    h('div.arintro-d', t('arSourceHint')),
  ));

  // Yarim kalan albüm varsa en uste - emek harcanmis.
  const draft = readDraft();
  if (draft) {
    screen.appendChild(h('div.label', t('arResumeTitle')));
    // Baslik KAYNAK adi olmali: yarim albumun henuz bir adi yok ve basliga
    // "Albumunu Yap" yazmak hicbir sey anlatmiyordu.
    const resume = card({
      ico: 'refresh',
      title: draft.name || draft.sourceName || t('albumMode'),
      desc: t('arResumeDesc', { n: draft.picks.length, total: ROUND_COUNT }),
      onClick: () => startSession(draft.source, draft.sourceName, draft),
    });
    const wrap = h('div.cards', resume);
    screen.appendChild(wrap);
    const drop = h('button.btn.ghost.block.mt', { type: 'button' }, t('arDiscardDraft'));
    drop.addEventListener('click', () => { clearDraft(); draw(); });
    screen.appendChild(drop);
  }

  screen.appendChild(h('div.label', t('chooseSource')));
  screen.appendChild(h('div.cards',
    card({
      ico: 'shuffle', iconClass: 'personal',
      title: t('arSourceMix'), desc: t('arSourceMixDesc'),
      onClick: () => startSession({ kind: 'mix' }, t('arSourceMix')),
    }),
    card({
      ico: 'heart',
      title: t('likedSongs'), desc: t('arSourceLikedDesc'),
      onClick: () => startSession({ kind: 'liked' }, t('likedSongs')),
    }),
    card({
      ico: 'trophy',
      title: `${t('topTracks')} — ${t('topMedium')}`,
      onClick: () => startSession({ kind: 'top', range: 'medium_term' }, `${t('topTracks')} (${t('topMedium')})`),
    }),
    card({
      ico: 'trophy',
      title: `${t('topTracks')} — ${t('topLong')}`,
      onClick: () => startSession({ kind: 'top', range: 'long_term' }, `${t('topTracks')} (${t('topLong')})`),
    }),
    card({
      ico: 'list',
      title: t('myPlaylists'), desc: t('arSourcePlaylistDesc'),
      onClick: () => go('playlists'),
    }),
    card({
      ico: 'mic',
      title: t('sourceArtist'), desc: t('arSourceArtistDesc'),
      onClick: () => go('artists'),
    }),
  ));

  // Kaydedilmis albumler
  const history = albumHistory();
  if (history.length) {
    screen.appendChild(h('div.label', t('arMyAlbums')));
    const list = h('div.cards');
    for (const a of history) {
      list.appendChild(card({
        thumb: (a.tracks[0] && a.tracks[0].art) || null,
        ico: 'package',
        title: a.name,
        desc: t('arAlbumMeta', {
          n: a.tracks.length,
          d: t('arMinutes', { n: Math.round(a.tracks.reduce((n, x) => n + (x.durationMs || 0), 0) / 60000) }),
        }),
        onClick: () => go('saved', { album: a }),
      }));
    }
    screen.appendChild(list);
  }

  screen.appendChild(h('div.spacer'));
  mount(root, screen);
}

/* -------------------- kaynak: calma listesi / sanatci -------------------- */

let playlistCache = null;

function drawPlaylists() {
  const screen = h('div.screen', topbar(t('myPlaylists'), null, () => go('source')));
  const listEl = h('div.cards.scroll-list');
  const filter = h('input.search-input', { type: 'text', placeholder: t('searchPlaylists'), autocomplete: 'off' });
  screen.appendChild(h('div.search', filter));
  screen.appendChild(listEl);
  mount(root, screen);

  const render = (items) => {
    clear(listEl);
    const q = fold(filter.value.trim());
    const shown = q ? items.filter((p) => fold(p.name).includes(q)) : items;
    if (!shown.length) { listEl.appendChild(h('div.empty-state', lang0('Sonuc yok', 'No results'))); return; }
    for (const p of shown.slice(0, 200)) {
      listEl.appendChild(card({
        thumb: p.art, title: p.name,
        desc: typeof p.count === 'number' ? t('tracks', { n: p.count }) : '',
        onClick: () => startSession({ kind: 'playlist', id: p.id }, p.name),
      }));
    }
  };
  filter.addEventListener('input', () => { if (playlistCache) render(playlistCache); });

  if (playlistCache) { render(playlistCache); return; }
  mount(listEl, loading());
  sp.myPlaylists()
    .then((items) => {
      playlistCache = items.filter((p) => p && p.id && p.count !== 0);
      if (!playlistCache.length) {
        mount(listEl, h('div.empty-state', lang0('Icinde sarki olan calma listen yok.', 'No playlist with tracks.')));
        return;
      }
      render(playlistCache);
    })
    .catch((err) => {
      mount(listEl, h('div.empty-state',
        h('div', t('errLoadPool')),
        h('div.tiny.mt', { style: { opacity: '.8', wordBreak: 'break-word' } }, String(err.message || err)),
      ));
    });
}

function drawArtists() {
  const screen = h('div.screen', topbar(t('sourceArtist'), null, () => go('source')));
  const input = h('input.search-input', { type: 'text', placeholder: t('searchArtist'), autocomplete: 'off' });
  const listEl = h('div.cards.scroll-list');
  screen.appendChild(h('div.search', input));
  screen.appendChild(listEl);
  mount(root, screen);
  input.focus();

  const show = (items) => {
    clear(listEl);
    if (!items.length) { listEl.appendChild(h('div.empty-state', lang0('Sonuc yok', 'No results'))); return; }
    for (const a of items) {
      listEl.appendChild(card({
        thumb: a.art, round: true, title: a.name,
        onClick: () => startSession({ kind: 'artist', id: a.id, name: a.name }, a.name),
      }));
    }
  };

  let timer = null;
  input.addEventListener('input', () => {
    clearTimeout(timer);
    const q = input.value.trim();
    if (!q) { clear(listEl); loadFollowed(); return; }
    timer = setTimeout(() => {
      sp.searchArtists(q).then(show).catch((err) => {
        toast(sp.classifyError(err) === 'QUOTA' ? t('errQuota') : t('errNetwork'), 'err', 6000);
      });
    }, 260);
  });

  const loadFollowed = () => {
    mount(listEl, loading());
    sp.followedArtists().then(show).catch(() => clear(listEl));
  };
  loadFollowed();
}

/* ============================== hazirlik ============================== */

/**
 * Havuzu yukler, turleri tarar, roundlari planlar.
 *
 * NOT: Begenilenler'de 3000+ sarki olabiliyor ve hepsini cekmek 60'tan fazla
 * sayfa demek. Albüm icin bu gerekmiyor; ust sinir koyuyoruz. `added_at`
 * sirasi yeniden eskiye oldugu icin kirpilan kisim en eski kayitlar olur -
 * ve "son donem" roundlari icin zaten istedigimiz sey bu.
 */
const LIKED_CAP = 1200;

async function loadSourceTracks(source, onCount) {
  switch (source.kind) {
    case 'liked':
      return sp.likedSongs(onCount, LIKED_CAP);
    case 'top':
      return sp.topTracks(source.range);
    case 'playlist':
      return sp.playlistTracks(source.id, onCount);
    case 'artist':
      return sp.artistTracks(source.id, source.name, onCount);
    case 'mix': {
      // Farkli pencereler farkli sinyaller tasiyor: begenilenler genislik,
      // short/medium son donem, long tum zamanlar derinligi.
      // Ardisik DEGIL paralel: dordu birlikte ~3sn, tek tek ~9sn olurdu.
      // (spotifyApi'nin kendi kapisi es zamanliligi 4'te tuttugu icin bu
      // guvenli - 8 es zamanli istek aninda 429 aliyor, olculdu.)
      const [liked, short, medium, long] = await Promise.all([
        sp.likedSongs(onCount, LIKED_CAP).catch(() => []),
        sp.topTracks('short_term').catch(() => []),
        sp.topTracks('medium_term').catch(() => []),
        sp.topTracks('long_term').catch(() => []),
      ]);
      // En cok dinlenenleri isaretliyoruz: "Zirve" roundu bunu kullanabilir.
      const topIds = new Set([...short, ...medium, ...long].map((x) => x.id));
      const all = sp.dedupeTracks([...liked, ...short, ...medium, ...long]);
      for (const tr of all) if (topIds.has(tr.id)) tr.isTop = true;
      return all;
    }
    default:
      return [];
  }
}

function startSession(source, sourceName, draft) {
  go('prep', { source, sourceName, draft: draft || null, phase: 'pool', done: 0, total: 0, count: 0 });
  runPrep(source, sourceName, draft || null);
}

async function runPrep(source, sourceName, draft) {
  scanCancelled = false;
  const alive = () => view.name === 'prep' && view.source === source;

  const patch = (next) => {
    if (!alive()) return;
    Object.assign(view, next);
    paintPrep();
  };

  let tracks = [];
  try {
    tracks = await loadSourceTracks(source, (n) => patch({ count: n }));
  } catch (err) {
    if (!alive()) return;
    showPrepError(err, source, sourceName, draft);
    return;
  }
  if (!alive()) return;

  if (!tracks || tracks.length < MIN_POOL) {
    mount(root, h('div.screen',
      topbar(t('albumMode'), null, () => go('source')),
      h('div.empty-state',
        h('div.es-title', t('errEmptyPool')),
        h('div.es-sub', t('arPoolTooSmall', { n: MIN_POOL })),
      ),
      (() => {
        const b = h('button.btn.primary.block', { type: 'button' }, t('back'));
        b.addEventListener('click', () => go('source'));
        return b;
      })(),
    ));
    return;
  }

  patch({ phase: 'genres', tracks });

  const scan = await indexGenres(tracks, (p) => patch({ done: p.done, total: p.total }), {
    cancelled: () => scanCancelled || !alive(),
    maxArtists: MAX_SCAN_ARTISTS,
  });
  if (!alive()) return;

  // Kisitlanmayi SAKLAMIYORUZ. Albüm yine kuruluyor (tur roundlari yerine
  // suzgecsiz brifingler geliyor) ama kullanici neden daha az tur roundu
  // gordugunu bilmeli - yoksa uygulama bozuk sanilir.
  if (scan.throttled) toast(t('arScanThrottled'), '', 6000);

  // Tohum kaynaga bagli: ayni kaynaktan tekrar baslarsan ayni round dizisi
  // gelir, ama yarim albüm devam ederken de dizide kayma olmaz.
  const seedStr = (draft && draft.seedStr) || `${source.kind}:${source.id || source.range || ''}:${Date.now()}`;
  const { rounds, stats } = planRounds(tracks, seedStr);

  session = {
    id: (draft && draft.id) || 'alb_' + hashSeed(seedStr + ':' + Date.now()).toString(36),
    source, sourceName, seedStr,
    pool: tracks,
    stats,
    rounds,
    picks: [],
    shuffles: new Array(ROUND_COUNT).fill(0),
    name: '',
  };

  // Yarim albumu geri yukle: kimlikleri havuzda arayip nesneye cevir.
  if (draft && Array.isArray(draft.picks) && draft.picks.length) {
    const byId = new Map(tracks.map((tr) => [tr.id, tr]));
    for (const id of draft.picks) {
      const tr = byId.get(id);
      if (tr) session.picks.push(tr);
    }
  }

  go('round', { index: session.picks.length });
}

function showPrepError(err, source, sourceName, draft) {
  const cls = sp.classifyError(err);
  const msg = cls === 'QUOTA' ? t('errQuota')
    : cls === 'FORBIDDEN' ? t('errForbiddenGeneric')
      : cls === 'AUTH' ? t('errAuthExpired')
        : String((err && err.spotifyMessage) || (err && err.message) || err);

  const retry = h('button.btn.primary.block', { type: 'button' }, icon('refresh', 16), t('retry'));
  retry.addEventListener('click', () => startSession(source, sourceName, draft));
  const back = h('button.btn.ghost.block.mt', { type: 'button' }, t('back'));
  back.addEventListener('click', () => go('source'));

  mount(root, h('div.screen',
    topbar(t('errLoadPool'), null, () => go('source')),
    h('div.empty-state',
      h('div.es-title', t('errLoadPool')),
      h('div.es-sub', { style: { maxWidth: '46ch', margin: '12px auto 0', textAlign: 'left' } }, msg),
    ),
    retry, back,
  ));
}

function drawPrep() { paintPrep(true); }

function paintPrep(full) {
  const v = view;
  if (full || !root.querySelector('.arprep')) {
    mount(root, h('div.screen',
      topbar(v.sourceName || t('albumMode'), null, () => { scanCancelled = true; go('source'); }),
      h('div.arprep',
        h('div.spinner'),
        h('div.arprep-t', ''),
        h('div.arprep-d', ''),
        h('div.arprep-bar', h('i')),
      ),
    ));
  }
  const wrap = root.querySelector('.arprep');
  if (!wrap) return;
  const tEl = wrap.querySelector('.arprep-t');
  const dEl = wrap.querySelector('.arprep-d');
  const bar = wrap.querySelector('.arprep-bar i');

  if (v.phase === 'genres') {
    tEl.textContent = t('arScanGenres', { done: nf(v.done || 0), total: nf(v.total || 0) });
    dEl.textContent = t('arScanGenresHint');
    const pct = v.total ? Math.round(((v.done || 0) / v.total) * 100) : 0;
    bar.style.width = pct + '%';
  } else {
    tEl.textContent = v.count ? t('preparingN', { n: nf(v.count) }) : t('arBuildingPool');
    dEl.textContent = '';
    bar.style.width = '0%';
  }
}

/* ================================ round ================================ */

function drawRound() {
  if (!session) { go('source'); return; }
  const idx = view.index;
  if (idx >= ROUND_COUNT) { go('done'); return; }

  const round = session.rounds[idx];
  const usedIds = new Set(session.picks.map((p) => p.id));
  const rctx = roundContext(session.stats, session.picks);
  const { tracks, pool, degraded } = candidatesFor(round, session.pool, rctx, usedIds, session.shuffles[idx]);

  const screen = h('div.screen',
    topbar(
      t('arRoundOf', { n: idx + 1, total: ROUND_COUNT }),
      session.sourceName,
      () => quitAlbum(),
    ),
    spine(idx),
    brief(round, pool, degraded),
    carousel(tracks, idx),
  );

  // Alt eylemler
  const actions = h('div.aractions');
  const reroll = h('button.btn.ghost', { type: 'button' }, icon('refresh', 16), t('arReroll', { n: CANDIDATES_SHOWN }));
  reroll.addEventListener('click', () => {
    session.shuffles[idx]++;
    stopAudio();
    draw();
  });
  actions.appendChild(reroll);
  if (idx > 0) {
    const undo = h('button.btn.ghost', { type: 'button' }, icon('back', 16), t('arUndo'));
    undo.addEventListener('click', () => {
      session.picks.pop();
      stopAudio();
      persistDraft();
      go('round', { index: session.picks.length });
    });
    actions.appendChild(undo);
  }
  screen.appendChild(actions);
  screen.appendChild(h('div.spacer'));

  mount(root, screen);
}

/** Albüm sirti: 10 yuva. Dolu olanlar kapak, siradaki notr beyaz cerceve. */
function spine(currentIdx) {
  const row = h('div.arspine');
  for (let i = 0; i < ROUND_COUNT; i++) {
    const pick = session.picks[i];
    const cls = pick ? '.done' : (i === currentIdx ? '.cur' : '');
    const slot = h('div.arslot' + cls, {
      title: pick ? `${i + 1}. ${pick.title} — ${pick.artist}` : `${i + 1}. ${t('arSlotEmpty')}`,
    });
    if (pick && pick.art) slot.appendChild(h('img', { src: pick.art, alt: '', loading: 'lazy' }));
    else slot.appendChild(h('span', String(i + 1)));
    row.appendChild(slot);
  }
  return row;
}

/** Round brifingi: baslik + aciklama + aday havuzu bilgisi. */
function brief(round, pool, degraded) {
  return h('div.arbrief',
    h('div.arbrief-h',
      h('div.arbrief-ico', icon(roundIcon(round), 18)),
      h('div.grow',
        h('div.arbrief-t', roundTitle(round)),
        h('div.arbrief-d', roundDesc(round)),
      ),
    ),
    // Acik roundlarda "bu konuya uyan N sarki var" yanlis olurdu: konu yok,
    // havuzun TAMAMI aday. Iki durumu ayri anlatiyoruz.
    degraded
      ? h('div.arbrief-note', t('arDegraded'))
      : h('div.arbrief-note.faint',
        roundTypeDef(round).open
          ? t('arOpenPool', { n: nf(pool) })
          : t('arCandidatePool', { n: nf(pool) })),
  );
}

function roundIcon(round) {
  if (round.kind === 'genre') return 'music';
  const map = {
    intro: 'play', outro: 'music', interlude: 'music', feature: 'mic',
    throwback: 'refresh', fresh: 'heart', deepcut: 'package',
    blend: 'shuffle', peak: 'trophy', wildcard: 'shuffle',
    calm: 'volume', nightdrive: 'music', singalong: 'mic', personal: 'heart',
  };
  return map[round.kind] || 'music';
}

/* ------------------------------ carousel ------------------------------ */

function carousel(tracks, idx) {
  const track = h('div.arcar');
  for (const tr of tracks) track.appendChild(candidateCard(tr, idx));
  if (!tracks.length) {
    return h('div.empty-state', lang0('Aday bulunamadi.', 'No candidates.'));
  }
  const wrap = h('div.arcar-wrap', track);

  // Nokta gostergesi - kaydirmayla senkron.
  const dots = h('div.ardots');
  tracks.forEach((_, i) => dots.appendChild(h('i' + (i === 0 ? '.on' : ''))));
  let raf = 0;
  track.addEventListener('scroll', () => {
    if (raf) return;
    raf = requestAnimationFrame(() => {
      raf = 0;
      const kids = Array.from(track.children);
      if (!kids.length) return;
      // En sola yakin kart etkin sayilir.
      const left = track.scrollLeft;
      let best = 0, bestD = Infinity;
      kids.forEach((k, i) => {
        const d = Math.abs(k.offsetLeft - track.offsetLeft - left);
        if (d < bestD) { bestD = d; best = i; }
      });
      Array.from(dots.children).forEach((d, i) => d.classList.toggle('on', i === best));
    });
  }, { passive: true });

  return h('div', wrap, dots);
}

function candidateCard(tr, idx) {
  const artBox = h('div.arcard-art');
  if (tr.art) artBox.appendChild(h('img', { src: tr.art, alt: '', loading: 'lazy' }));
  else artBox.appendChild(h('div.ph', icon('music', 28)));

  const playBtn = h('button.arplay', {
    type: 'button',
    'aria-label': t('arListen'),
    dataset: { tid: tr.id },
  }, icon('play', 16));
  playBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    audition(tr);
  });
  artBox.appendChild(playBtn);

  const bits = [];
  if (tr.year) bits.push(String(tr.year));
  if (tr.genre) bits.push(tr.genre);
  else if (tr.bucket && tr.bucket !== 'other') bits.push(t('arB_' + tr.bucket));

  const pick = h('button.btn.primary.block', { type: 'button' }, t('arPickThis'));
  pick.addEventListener('click', () => choose(tr, idx));

  return h('div.arcard',
    artBox,
    h('div.arcard-t', tr.title),
    h('div.arcard-a', tr.artist),
    h('div.arcard-m', bits.join(' · ') || fmtDuration(tr.durationMs || 0)),
    pick,
  );
}

function choose(tr, idx) {
  stopAudio();
  session.picks[idx] = tr;
  session.picks.length = idx + 1;      // geri alip yeniden secince kuyruk temiz kalsin
  persistDraft();
  if (session.picks.length >= ROUND_COUNT) {
    go('done');
  } else {
    go('round', { index: session.picks.length });
  }
}

function persistDraft() {
  if (!session) return;
  saveDraft({
    at: Date.now(),
    id: session.id,
    source: session.source,
    sourceName: session.sourceName,
    seedStr: session.seedStr,
    name: session.name,
    picks: session.picks.map((p) => p.id),
  });
}

async function quitAlbum() {
  if (session && session.picks.length) {
    const ok = await confirmDialog({
      title: t('arQuit'),
      message: t('arQuitMsg', { n: session.picks.length }),
      confirmText: t('arQuit'),
      danger: true,
    });
    if (!ok) return;
  }
  clearDraft();
  stopAudio();
  session = null;
  go('source');
}

/* ================================= ses ================================= */

function paintPlayButtons() {
  const btns = root ? root.querySelectorAll('.arplay') : [];
  for (const b of btns) {
    const on = b.dataset.tid === audio.trackId;
    b.classList.toggle('on', on && audio.state === 'playing');
    b.classList.toggle('busy', on && audio.state === 'loading');
    clear(b);
    b.appendChild(icon(on && audio.state === 'playing' ? 'pause' : 'play', 16));
  }
}

function stopAudio() {
  audio.token++;
  audio.trackId = null;
  audio.state = 'idle';
  // player.stop() bekleyen klip sozunu MUTLAKA cozer (main.css §5.2 hatasi);
  // burada await etmiyoruz cunku cagiranlar senkron akista.
  player.stop().catch(() => {});
  paintPlayButtons();
}

async function audition(tr) {
  // Ayni karta tekrar basmak durdurur.
  if (audio.trackId === tr.id && audio.state !== 'idle') { stopAudio(); return; }

  audio.token++;
  const token = audio.token;
  await player.stop().catch(() => {});
  audio.trackId = tr.id;
  audio.state = 'loading';
  paintPlayButtons();

  try {
    const res = await player.loadTrack(tr, 0);
    if (token !== audio.token) return;
    if (!res || !res.ok) {
      toast(t('arNoPreview'), 'err', 3000);
      if (token === audio.token) { audio.trackId = null; audio.state = 'idle'; paintPlayButtons(); }
      return;
    }

    // Oyunun "nakarat" mantigini aynen kullaniyoruz: onizlemede biraz iceri,
    // tam sarkida %32. Sonra sessizligi atla.
    let start = computeStart(res.timelineMs, !!res.isPreview, 'hook', tr.id, AUDITION_MS);
    start = Math.max(start, player.onsetMs(start));
    const safeEnd = Math.max(0, (res.timelineMs || 30000) - 250);
    const dur = Math.max(3000, Math.min(AUDITION_MS, safeEnd - start));

    audio.state = 'playing';
    paintPlayButtons();
    await player.playClip(start, dur);
  } catch (err) {
    if (token === audio.token) toast(String((err && err.message) || err), 'err', 3000);
  } finally {
    // Kusak kontrolu: bu dinletme hala guncel olan mi?
    if (token === audio.token) {
      audio.trackId = null;
      audio.state = 'idle';
      paintPlayButtons();
    }
  }
}

/* ============================== bitis ekrani ============================== */

function albumNameCandidates() {
  // Uydurma siirsel adlar yerine parca adlari: albumler gercek hayatta da
  // genelde bir parcadan adini alir ve bu her zaman anlamli bir sonuc verir.
  const seen = new Set();
  const out = [];
  for (const p of session.picks) {
    const n = String(p.title || '').trim();
    if (!n || seen.has(fold(n))) continue;
    seen.add(fold(n));
    out.push(n);
  }
  return out;
}

function drawDone() {
  if (!session || session.picks.length < 1) { go('source'); return; }

  const profile = albumProfile(session.picks, session.stats);
  const names = albumNameCandidates();
  if (!session.name) {
    session.nameIdx = Math.abs(hashSeed(session.id)) % Math.max(1, names.length);
    session.name = names[session.nameIdx] || t('albumMode');
  }

  const screen = h('div.screen',
    topbar(t('arDoneTitle'), session.sourceName, () => quitAlbum()),
  );

  /* --- kapak mozaigi + ad --- */
  screen.appendChild(h('div.center',
    mosaic(session.picks),
  ));

  const nameInput = h('input.search-input.arname', {
    type: 'text', value: session.name, autocomplete: 'off',
    'aria-label': t('arNameLabel'),
  });
  nameInput.addEventListener('input', () => { session.name = nameInput.value; });
  const cycle = h('button.iconbtn', { type: 'button', 'aria-label': t('arCycleName') }, icon('refresh', 16));
  cycle.addEventListener('click', () => {
    if (!names.length) return;
    session.nameIdx = ((session.nameIdx || 0) + 1) % names.length;
    session.name = names[session.nameIdx];
    nameInput.value = session.name;
  });

  screen.appendChild(h('div.label', t('arNameLabel')));
  screen.appendChild(h('div.arnamerow', nameInput, cycle));
  screen.appendChild(h('div.field',
    h('div.help', t('arNameHint')),
  ));

  /* --- tracklist --- */
  screen.appendChild(h('div.label', t('arSpine')));
  screen.appendChild(tracklist(session.picks, session.rounds));

  /* --- profil --- */
  if (profile) {
    screen.appendChild(h('div.label', t('arProfileTitle')));
    screen.appendChild(profileCard(profile, session.rounds));
  }

  screen.appendChild(h('div.spacer'));

  const save = h('button.btn.primary.block', { type: 'button' }, icon('check', 16), t('arSaveAlbum'));
  save.addEventListener('click', () => {
    session.name = (nameInput.value || '').trim() || t('albumMode');
    saveAlbum({
      id: session.id,
      at: Date.now(),
      name: session.name,
      sourceName: session.sourceName,
      picks: session.picks,
      rounds: session.rounds,
      profile,
    });
    clearDraft();
    toast(t('arSavedToast'), 'ok');
    session = null;
    go('source');
  });
  screen.appendChild(save);

  const again = h('button.btn.ghost.block.mt', { type: 'button' }, icon('refresh', 16), t('arNewAlbum'));
  again.addEventListener('click', () => {
    clearDraft();
    const src = session.source, name = session.sourceName;
    session = null;
    startSession(src, name);
  });
  screen.appendChild(again);

  mount(root, screen);
}

function mosaic(picks) {
  const arts = [];
  const seen = new Set();
  for (const p of picks) {
    if (p.art && !seen.has(p.art)) { seen.add(p.art); arts.push(p.art); }
    if (arts.length === 4) break;
  }
  const box = h('div.armosaic');
  if (!arts.length) {
    box.appendChild(h('div.ph', icon('package', 32)));
    return box;
  }
  // 1 kapak varsa tam, 2-3 varsa tekrar ederek 4'e tamamla - yarim mozaik
  // kirik gorunuyor.
  const four = arts.length >= 4 ? arts.slice(0, 4)
    : Array.from({ length: 4 }, (_, i) => arts[i % arts.length]);
  for (const a of four) box.appendChild(h('img', { src: a, alt: '', loading: 'lazy' }));
  return box;
}

function tracklist(picks, rounds) {
  const wrap = h('div.artracks');
  picks.forEach((p, i) => {
    const round = rounds[i];
    const row = h('div.artrack',
      h('div.artrack-n', String(i + 1).padStart(2, '0')),
      p.art ? h('img.artrack-art', { src: p.art, alt: '', loading: 'lazy' })
        : h('div.artrack-art.ph', icon('music', 14)),
      h('div.artrack-body',
        h('div.artrack-t', p.title),
        h('div.artrack-a', p.artist),
      ),
      h('div.artrack-side',
        h('div.artrack-round', round ? roundTitle(round) : ''),
        h('div.artrack-d', fmtDuration(p.durationMs || 0)),
      ),
    );
    wrap.appendChild(row);
  });
  const total = picks.reduce((n, p) => n + (p.durationMs || 0), 0);
  wrap.appendChild(h('div.artracks-foot',
    h('span', t('arAlbumMeta', { n: picks.length, d: t('arMinutes', { n: Math.round(total / 60000) }) })),
  ));
  return wrap;
}

/* ---------------------------- profil karti ---------------------------- */

function profileCard(pf, rounds) {
  const rows = [];

  if (pf.dominant) {
    // Yuzde isareti dile gore yer degistirir: Turkce "%40", Ingilizce "40%".
    rows.push([t('arPfDominant'),
      `${t('arB_' + pf.dominant)} · ${pct(pf.dominantShare)}`]);
  }
  if (pf.minYear && pf.maxYear) {
    rows.push([t('arPfYears'), pf.minYear === pf.maxYear ? String(pf.minYear) : `${pf.minYear}–${pf.maxYear}`]);
  }
  rows.push([t('arPfArtists'), nf(pf.distinctArtists)]);
  rows.push([t('arPfLength'), t('arMinutes', { n: Math.round(pf.totalMs / 60000) })]);
  if (pf.traits && pf.traits.length) {
    rows.push([t('arPfCharacter'), pf.traits.slice(0, 3).map((x) => t('arTr_' + x)).join(' · ')]);
  }

  const box = h('div.arprof');
  for (const [k, v] of rows) {
    box.appendChild(h('div.arprof-row', h('span.k', k), h('span.v', v)));
  }

  if (pf.boldest && pf.boldest.track) {
    const b = pf.boldest;
    const r = rounds[b.index];
    box.appendChild(h('div.arprof-bold',
      h('div.k', t('arPfBoldest')),
      h('div.arprof-boldbody',
        b.track.art ? h('img', { src: b.track.art, alt: '', loading: 'lazy' }) : null,
        h('div.grow',
          h('div.arprof-boldt', b.track.title),
          h('div.arprof-bolda', `${b.track.artist}${r ? ' · ' + t('arRoundOf', { n: b.index + 1, total: ROUND_COUNT }) + ' ' + roundTitle(r) : ''}`),
        ),
      ),
    ));
  }

  const note = arNote(pf);
  if (note) {
    box.appendChild(h('div.arprof-note',
      h('div.k', t('arPfNote')),
      h('p', note),
    ));
  }
  return box;
}

/**
 * A&R notu. Her cumle OLCULEBILIR bir olgudan uretiliyor; kural tutmuyorsa
 * cumle de yok. Rastgele iltifat uretmiyoruz - kullaniciya kendi albumu
 * hakkinda dogru olmayan bir sey soylemek modun butun anlamini bozar.
 */
function arNote(pf) {
  const parts = [];
  if (pf.traits.includes('focused') && pf.dominant) {
    parts.push(t('arNoteFocused', { g: t('arB_' + pf.dominant) }));
  } else if (pf.traits.includes('eclectic')) {
    parts.push(t('arNoteEclectic', { n: pf.distinctBuckets }));
  }
  if (pf.traits.includes('archival') && pf.minYear && pf.maxYear) {
    parts.push(t('arNoteArchival', { a: pf.minYear, b: pf.maxYear, s: pf.spread }));
  } else if (pf.traits.includes('snapshot') && pf.avgYear) {
    parts.push(t('arNoteSnapshot', { a: pf.avgYear }));
  }
  if (pf.distinctArtists === pf.trackCount && pf.trackCount >= 8) {
    parts.push(t('arNoteArtists', { n: pf.distinctArtists }));
  }
  if (pf.boldest && pf.boldest.track && pf.distinctBuckets > 1) {
    parts.push(t('arNoteBold', { t: pf.boldest.track.title }));
  }
  return parts.slice(0, 3).join(' ');
}

/* -------------------------- kayitli albüm gorunumu -------------------------- */

function drawSavedAlbum() {
  const a = view.album;
  if (!a) { go('source'); return; }

  const screen = h('div.screen', topbar(a.name, a.sourceName || '', () => go('source')));
  screen.appendChild(h('div.center', mosaic(a.tracks)));
  screen.appendChild(h('div.label', t('arSpine')));
  // Kayitli albumde round bilgisi parcanin uzerinde duruyor.
  screen.appendChild(tracklist(a.tracks, a.tracks.map((tr) => (
    tr.roundKind === 'genre' ? { kind: 'genre', bucket: tr.roundBucket } : { kind: tr.roundKind || 'wildcard' }
  ))));
  if (a.profile) {
    screen.appendChild(h('div.label', t('arProfileTitle')));
    screen.appendChild(profileCard(a.profile, a.tracks.map((tr) => (
      tr.roundKind === 'genre' ? { kind: 'genre', bucket: tr.roundBucket } : { kind: tr.roundKind || 'wildcard' }
    ))));
  }
  screen.appendChild(h('div.spacer'));

  const del = h('button.btn.danger.block.mt', { type: 'button' }, lang0('Albumu sil', 'Delete album'));
  del.addEventListener('click', async () => {
    if (!await confirmDialog({
      title: lang0('Albumu sil', 'Delete album'),
      message: lang0(`"${a.name}" silinecek. Bu geri alinamaz.`, `"${a.name}" will be deleted. This cannot be undone.`),
      confirmText: lang0('Sil', 'Delete'),
      danger: true,
    })) return;
    deleteAlbum(a.id);
    go('source');
  });
  screen.appendChild(del);

  mount(root, screen);
}
