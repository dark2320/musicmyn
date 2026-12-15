/** Oyun ekrani. */

import { h, icon, mount, clear } from '../lib/dom.js';
import { t, lang } from '../i18n.js';
import { toast } from './overlay.js';
import { settings, setSetting, WAVE_BARS } from '../config.js';
import { fmtClip, fmtDuration } from '../lib/text.js';
import { createSearchBox } from './searchBox.js';
import { player } from '../audio/player.js';
import * as store from '../lib/store.js';
import { hashSeed, rngFrom } from '../lib/store.js';
import * as stats from '../game/stats.js';
import { fmtScore } from '../game/scoring.js';
import { submitRun } from '../sources/leaderboard.js';

let ctx = null, root = null, game = null;
let box = null;              // arama kutusu
let refs = {};
let playing = false;
let playToken = 0;           // eski calmalar yenisini bozmasin diye kusak sayaci
let autoTimer = null;
let keyHandler = null;
let revealedAt = 0;
let loadFailed = false;
let summary = null;          // run ozeti gosteriliyorsa dolu
let submitStatus = null;     // skor tablosu gonderim sonucu
let warnedStartPreview = false; // 'basindan' + onizleme uyarisi oyun basina bir kez

export function renderPlay(container, context, gameInstance) {
  ctx = context;
  root = container;
  if (game !== gameInstance) {
    detach();
    game = gameInstance;
    summary = null;
    warnedStartPreview = false;
    attach();
  }
  build();
  if (!game.round && !summary && !loadFailed) startRound();
}

export function teardownPlay() {
  detach();
  game = null;
  box = null;
  refs = {};
  summary = null;
}

/* ------------------------ arkaplan gecisi ------------------------ */

/**
 * Sarki acildiginda ekranin arkasini o albumun kapagina yavasca gecirir.
 * Gorsel once bellege yuklenir; yoksa gecis ortasinda ani bir zipla olur.
 */
function setArtBackground(url, mode) {
  const el = document.getElementById('art-bg');
  if (!el) return;
  const img = el.querySelector('.art-bg-img');
  if (!url || !mode) {
    el.classList.remove('on', 'lose');
    return;
  }
  const pre = new Image();
  pre.decoding = 'async';
  pre.onload = () => {
    if (!document.getElementById('art-bg')) return;
    img.style.backgroundImage = `url("${url.replace(/"/g, '%22')}")`;
    el.classList.toggle('lose', mode === 'lose');
    el.classList.add('on');
  };
  pre.src = url;
}

/* --------------------------- calma gostergesi --------------------------- */

/**
 * Tek bir ilerleme dili: tarama cizgisi dalga formunun uzerinde soldan
 * duyulan noktaya kadar suzuluyor. Onceden hem cal dugmesinin etrafinda bir
 * halka hem de bu vardi - ayni bilgiyi iki yerde anlatmak gurultu.
 */
function runScan(durMs) {
  const el = refs.scan;
  if (!el) return;
  el.style.transition = 'none';
  el.style.left = '0%';
  el.style.opacity = '1';
  void el.getBoundingClientRect();   // reflow: iki atama birlesmesin
  el.style.transition = `left ${Math.max(120, durMs)}ms linear`;
  el.style.left = (refs.scanTo || 0).toFixed(2) + '%';
}

function resetScan() {
  const el = refs.scan;
  if (!el) return;
  el.style.transition = 'opacity 220ms ease';
  el.style.opacity = '0';
}

/* ------------------------------- olaylar ------------------------------- */

function attach() {
  game.addEventListener('round', onRound);
  game.addEventListener('stage', onStage);
  game.addEventListener('result', onResult);
  game.addEventListener('unplayable', onUnplayable);
  game.addEventListener('exhausted', onExhausted);
  game.addEventListener('runComplete', onRunComplete);
  game.addEventListener('error', onError);

  keyHandler = (e) => {
    // activeElement degil e.target: tahmini gonderen Enter, sonuc ekrani
    // cizildikten sonra da yukari kabariyor ve odak artik input'ta olmadigi
    // icin yanlislikla "sonraki sarki" kisayolunu tetikliyordu.
    const tag = (e.target && e.target.tagName) || '';
    if (/INPUT|TEXTAREA|SELECT/.test(tag)) return;
    if (e.key === ' ') { e.preventDefault(); doPlay(); return; }
    if (e.key === 'Enter' && !summary && game.round && game.round.status !== 'playing') {
      if (Date.now() - revealedAt < 400) return;   // sonuc ekrani bir an gorunsun
      e.preventDefault();
      startRound();
    }
  };
  document.addEventListener('keydown', keyHandler);
}

function detach() {
  if (!game) return;
  game.removeEventListener('round', onRound);
  game.removeEventListener('stage', onStage);
  game.removeEventListener('result', onResult);
  game.removeEventListener('unplayable', onUnplayable);
  game.removeEventListener('exhausted', onExhausted);
  game.removeEventListener('runComplete', onRunComplete);
  game.removeEventListener('error', onError);
  if (keyHandler) document.removeEventListener('keydown', keyHandler);
  keyHandler = null;
  clearTimeout(autoTimer);
  playToken++;
  playing = false;
  setArtBackground(null, null);
  player.stop();
}

function onRound() {
  playing = false;
  loadFailed = false;
  summary = null;
  setArtBackground(null, null);
  if (box) { box.reset(); box.setIndex(game.index); box.setDisabled(false); }
  build();
  // "Sarkinin basindan" + onizleme motoru: iTunes/Deezer onizlemeleri sarkinin
  // ortasindan kesildigi icin gercek baslangic sesi elimizde YOK. Sessizce
  // ortadan calmak yerine oyun basina bir kez durustce soyluyoruz.
  const r = game && game.round;
  if (r && r.isPreview && game.clipStart === 'start' && !warnedStartPreview) {
    warnedStartPreview = true;
    toast(t('startNeedsFull'), '', 7000);
  }
  if (settings().autoplayOnLoad) schedulePlay(340);
}
function onStage() { build(); schedulePlay(140); }
function onResult(e) {
  revealedAt = Date.now();
  const r = e.detail && e.detail.round;
  const art = r && (r.art || (r.track && r.track.art));
  setArtBackground(art, e.detail && e.detail.won ? 'win' : 'lose');
  build();
}
function onUnplayable(e) {
  const tr = e.detail && e.detail.track;
  toast(t('unplayable') + (tr ? ` (${tr.title})` : ''), '', 2200);
}
function onExhausted() { loadFailed = false; summary = null; build(); }
function onRunComplete(e) {
  summary = e.detail;
  setArtBackground(null, null);
  stats.recordRun(summary.total, summary.total - summary.raw);
  submitStatus = null;
  build();
  // Skor tablosuna gonderim arka planda; sonuc gelince satiri guncelliyoruz.
  submitRun(summary).then((res) => {
    if (res && res.ok) submitStatus = { ok: true, rank: res.rank };
    else if (res && res.error) submitStatus = { ok: false, msg: res.error };
    else submitStatus = null;
    if (summary) build();
  });
}
function onError(e) {
  const r = (e.detail && e.detail.reason) || '';
  if (r === 'NO_PLAYABLE') { loadFailed = true; toast(t('poolTooSmall'), 'err', 5000); build(); }
  else if (r) toast(r, 'err', 4000);
}

/* -------------------------------- eylemler -------------------------------- */

async function startRound() {
  clearTimeout(autoTimer);
  const r = await game.nextRound();
  if (!r && !summary) build();
}

function schedulePlay(delay) {
  clearTimeout(autoTimer);
  autoTimer = setTimeout(() => { autoTimer = null; doPlay({ restart: true }); }, delay);
}

/**
 * Cal / durdur.
 *
 * Kusak sayaci (playToken) sart: eski bir calma bittiginde `playing` bayragini
 * sifirlarsa, o sirada baslamis yeni calmayi "duruyor" gosterir. Ayrica motorun
 * stop() cagrisi bekleyen sozu artik cozdugu icin kilitlenme kalmadi.
 */
async function doPlay(opts = {}) {
  if (!game || !game.round) return;
  if (playing && !opts.restart) { game.stopAudio(); return; }

  // Onemli: burada `await game.stopAudio()` YOK. Motorun playClip'i zaten
  // ilk is olarak stop() cagiriyor ve bekleyen sozu cozuyor; burada ayrica
  // beklemek dokunus ile ses arasina bir tur daha gecikme koyuyordu.
  const token = ++playToken;
  playing = true;
  updatePlayBtn();
  const over = game.round.status !== 'playing';
  runScan(over ? 30000 : game.currentAudible);
  try {
    if (over) await game.playFull();
    else await game.playCurrent();
  } catch (err) {
    toast(String(err.message || err), 'err', 3000);
  } finally {
    if (token === playToken) {
      playing = false;
      updatePlayBtn();
      resetScan();
    }
  }
}

function doSkip() {
  if (!game.round || game.round.status !== 'playing') return;
  clearTimeout(autoTimer);
  playToken++;
  playing = false;
  player.stop();
  const res = game.skip();
  if (!res.over) build();
}

function doGuess(track) {
  if (!game.round || game.round.status !== 'playing') return;
  clearTimeout(autoTimer);
  playToken++;
  playing = false;
  player.stop();
  const res = game.submitGuess(track);
  if (!res.over) build();
}

/* --------------------------------- cizim --------------------------------- */

function updatePlayBtn() {
  if (!refs.playBtn) return;
  refs.playBtn.classList.toggle('playing', playing);
  clear(refs.playBtn);
  refs.playBtn.appendChild(icon(playing ? 'pause' : 'play', 24));
}

/* ------------------------------ dalga formu ------------------------------ */

// WAVE_BARS config'ten geliyor: oyun motoru tepe zarfini ayni cozunurlukte
// hesaplamali, yoksa cubuklar hizalanmaz.


/**
 * Zaman ekseni dogrusal degil: pos = (t/max)^0.45.
 * Dogrusal olsaydi 0.1sn ile 0.5sn solda birbirine yapisik iki cizgi olurdu;
 * bu egri erken asamalara nefes alacak yer veriyor ve merdivenin ritmini
 * gozle okunur kiliyor.
 */
const wavePos = (ms, max) => Math.pow(Math.max(0, ms) / max, 0.45);

/**
 * TEK ve SABIT dalga formu - her sarki icin ayni.
 *
 * Onceki surumde cubuk yukseklikleri parca kimliginden tureniyordu; guzel
 * duruyordu ama her sarkiya sabit bir gorsel PARMAK IZI veriyordu. Oyuncu
 * sarkiyi henuz 0.1 saniye duymadan siluetinden taniyabilirdi. Bu bir olcek,
 * bir gorsellestirme degil - bilgi tasimamali.
 */
function waveHeights() {
  const rnd = rngFrom(hashSeed('musicmyn-scale-v1'));
  const out = new Array(WAVE_BARS);
  let prev = 0.5;
  for (let i = 0; i < WAVE_BARS; i++) {
    // Yumusatilmis gurultu + genel zarf: saf rastgelelik "dalga formu" gibi durmuyor.
    const noise = rnd();
    prev = prev * 0.55 + noise * 0.45;
    const env = 0.55 + 0.45 * Math.sin((i / WAVE_BARS) * Math.PI * 1.6 + 0.6);
    out[i] = Math.max(0.12, Math.min(1, prev * env * 1.5));
  }
  return out;
}

const WAVE_SHAPE = waveHeights();

function waveform() {
  const round = game.round;
  const stages = game.stages;
  const max = stages[stages.length - 1];
  const heard = wavePos(game.currentDuration, max) * 100;

  // Iki katman:
  //  - alt (sonuk): notr yer tutucu, her sarkida ayni -> hicbir bilgi vermez
  //  - ust (vurgu, duyulan kadar kirpik): sarkinin GERCEK ses zarfi
  // Boylece her sarkinin kendi dalga formu var ama yalnizca duydugun kadari
  // aciga cikiyor; henuz duymadigin kismin sekli sizmiyor.
  const real = round && round.peaks;
  const baseHeights = WAVE_SHAPE.map((v) => v * 0.45);
  const heardHeights = real && real.length === WAVE_BARS ? real : WAVE_SHAPE;

  const bars = (cls, hs) => h('div.wave-bars' + cls,
    ...hs.map((v) => h('i', { style: { height: (v * 100).toFixed(1) + '%' } })),
  );

  const ticks = h('div.wave-ticks');
  stages.forEach((ms, i) => {
    const left = wavePos(ms, max) * 100;
    const done = round && i < round.stage;
    const cur = round && i === round.stage;
    ticks.appendChild(h('span.wave-tick' + (cur ? '.cur' : done ? '.done' : ''),
      { style: { left: left + '%' } }, fmtClip(ms)));
  });

  const marks = h('div.wave-marks',
    ...stages.slice(0, -1).map((ms) => h('i', { style: { left: (wavePos(ms, max) * 100) + '%' } })),
  );

  const scan = h('div.wave-scan');
  refs.scan = scan;
  refs.scanTo = heard;

  return h('div.wave' + (real ? '.real' : ''),
    bars('', baseHeights),
    // clip-path ile kirpiyoruz: genislik verseydik icerideki cubuklar da
    // daralir ve dalga formu ezilirdi; boyle cubuklar yerinde kaliyor.
    h('div.wave-heard', { style: { clipPath: `inset(0 ${(100 - heard).toFixed(2)}% 0 0)` } }, bars('.on', heardHeights)),
    marks,
    scan,
    h('div.wave-head', { style: { left: heard.toFixed(2) + '%' } }),
    ticks,
  );
}

function guessRows() {
  const round = game.round;
  const stages = game.stages;
  const rows = h('div.guesses');
  const guesses = (round && round.guesses) || [];
  for (let i = 0; i < stages.length; i++) {
    const g = guesses[i];
    if (!g) {
      rows.appendChild(h('div.guess.empty', h('span.n', i + 1), h('span.txt.faint', '—')));
      continue;
    }
    if (g.kind === 'skip') {
      rows.appendChild(h('div.guess.skip', h('span.n', i + 1), h('span.txt', t('guessSkipped')), h('span.mark', '↷')));
    } else {
      rows.appendChild(h('div.guess.' + (g.kind === 'correct' ? 'correct' : 'wrong'),
        h('span.n', i + 1),
        h('span.txt', g.track ? g.track.title : '', g.track ? h('em', ' — ' + (g.track.artist || (g.track.artists || []).join(', '))) : ''),
        h('span.mark', g.kind === 'correct' ? icon('check', 16) : icon('close', 16)),
      ));
    }
  }
  return rows;
}

function placeholderArt() {
  return 'data:image/svg+xml,' + encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100" fill="#1a1a26"/><text x="50" y="62" font-size="42" text-anchor="middle" fill="#4a4a5e">♪</text></svg>`,
  );
}

function revealPanel() {
  const round = game.round;
  const tr = round.track;
  const won = round.status === 'won';
  const last = game.runComplete;

  const nextBtn = h('button.btn.primary.block', { type: 'button' },
    icon(last ? 'trophy' : 'skip', 18), last ? t('runDone') : t('nextSong'));
  nextBtn.addEventListener('click', () => startRound());

  const fullBtn = h('button.btn', { type: 'button' }, icon('play', 16), t('playFull'));
  fullBtn.addEventListener('click', () => doPlay({ restart: true }));

  const spBtn = h('a.btn', { href: tr.spotifyUrl || '#', target: '_blank', rel: 'noopener' },
    icon(tr.source === 'soundcloud' ? 'soundcloud' : 'spotify', 16),
    tr.source === 'soundcloud' ? 'SoundCloud' : t('openSpotify'));

  const attempt = round.solvedAt || 0;
  return h('div.reveal',
    h('div.glass.reveal-panel',
      h('div.verdict' + (won ? '.win' : '.lose'), won ? t('correct') : t('failed')),
      h('div.sub', won
        ? (attempt === 1 && game.stages[0] <= 150 ? t('solvedFirst') : t('solvedIn', { n: attempt }))
        : t('revealed')),
      h('img.cover-lg' + (won ? '.pop' : ''), { src: round.art || tr.art || placeholderArt(), alt: tr.title }),
      h('div.song', tr.title),
      h('div.artist', tr.artist || (tr.artists || []).join(', ')),
      tr.album ? h('div.album', tr.album) : null,
      won && round.score ? scoreCard(round.score) : null,
    ),
    h('div.actions', nextBtn, h('div.row', fullBtn, spBtn)),
  );
}

/**
 * Tur puani dokumu.
 *
 * Makbuz gibi okunur: once taban, sonra carpanlar, en altta cizgi ve toplam.
 * Onceki surumde iki sutunlu bir izgaraydi ve "Taban 1.200" ile "Cabukluk ×1.23"
 * yan yana duruyordu - farkli birimler ayni gorsel sirada, neyin neyle
 * carpildigi okunmuyordu. Ayrica <1 carpanlar kirmiziydi; oysa "5 kez dinledin"
 * bir ceza degil bilgi, kirmizi boyamak yaniltiyordu.
 */
function scoreCard(score) {
  const LABEL = {
    speed: 'sSpeed', precision: 'sPrecision', replay: 'sReplay',
    difficulty: 'sDifficulty', mode: 'sMode', ladder: 'sLadder', streak: 'sStreak',
  };
  return h('div.scorecard',
    h('div.srow.base',
      h('span.sk', t('sBase')),
      h('span.sv', fmtScore(score.base)),
    ),
    ...score.parts.map((p) => h('div.srow',
      h('span.sk', t(LABEL[p.key] || p.key)),
      h('span.sv' + (p.mult > 1 ? '.up' : ''), '×' + p.mult.toFixed(2)),
    )),
    h('div.srow.total',
      h('span.sk', t('score')),
      h('span.sv', '+' + fmtScore(score.total)),
    ),
  );
}

/* ------------------------------ run ozeti ------------------------------ */

function summaryPanel() {
  const s = summary;
  const rate = s.played ? Math.round((s.solved / s.played) * 100) : 0;

  const boxes = h('div.statgrid',
    h('div.statbox', h('div.v', fmtDuration(s.elapsedMs)), h('div.k', t('statTotalTime'))),
    h('div.statbox', h('div.v', fmtDuration(s.listenMs)), h('div.k', t('statListenTime'))),
    h('div.statbox', h('div.v', `${s.solved}/${s.played}`), h('div.k', t('statSolvedOf'))),
    h('div.statbox', h('div.v', rate + '%'), h('div.k', t('statWin'))),
  );

  const BONUS = { perfect: 'bPerfect', flawless: 'bFlawless', endurance: 'bEndurance' };
  const scoreBlock = h('div.runscore',
    h('div.rsn', fmtScore(s.total)),
    h('div.rsu', t('runScore')),
    s.bonuses && s.bonuses.length
      ? h('div.rsb', ...s.bonuses.map((b) => h('span.pill.ok', t(BONUS[b.key] || b.key) + '  +' + fmtScore(b.value))))
      : null,
    submitStatus && submitStatus.ok
      ? h('div.tiny.mt', h('span.pill.accent', t('lbSubmitted', { rank: submitStatus.rank })))
      : submitStatus && !submitStatus.ok
        ? h('div.tiny.faint.mt', t('lbFailed'))
        : null,
  );

  const list = h('div.runlist');
  s.log.forEach((r, i) => {
    list.appendChild(h('div.runrow' + (r.won ? '.won' : '.lost'), { style: { animationDelay: Math.min(i * 40, 400) + 'ms' } },
      h('img.rt', { src: r.art || placeholderArt(), alt: '', loading: 'lazy' }),
      h('div.rmeta', h('div.rt1', r.title), h('div.rt2', r.artist)),
      h('div.rres', r.won ? fmtClip(game.stages[Math.max(0, r.attempt - 1)]) : '✕'),
    ));
  });

  const again = h('button.btn.primary.block', { type: 'button' }, icon('refresh', 18), t('newRun'));
  again.addEventListener('click', () => {
    if (game.bag.empty) game.resetPool(); else game.startNewRun();
    summary = null;
    submitStatus = null;
    startRound();
  });
  const lb = h('button.btn', { type: 'button' }, icon('trophy', 16), t('leaderboard'));
  lb.addEventListener('click', () => ctx.openLeaderboard());
  const home = h('button.btn', { type: 'button' }, t('back'));
  home.addEventListener('click', () => ctx.go('home'));

  return h('div.reveal',
    h('div.glass.reveal-panel',
      h('div.verdict.win', t('runDone')),
      h('div.sub', t('runDoneSub', { solved: s.solved, total: s.played })),
      scoreBlock,
      boxes,
      h('div.tiny.faint', { style: { marginTop: '-8px', marginBottom: '4px' } }, t('listenTimeHint')),
      h('div.tiny.faint', t('statRealAudio', { t: fmtDuration(s.audibleMs) })),
      s.poolExhausted ? h('div.pill.accent', { style: { marginTop: '14px' } }, t('poolFinished')) : null,
      list,
    ),
    h('div.actions', again, h('div.row', lb, home)),
  );
}

/* --------------------------------- kabuk --------------------------------- */

function build() {
  const progress = game.progress;
  // Havuz ilerlemesi varsayilan olarak GIZLI: "70 sarkinin 41'ini bitirdin"
  // bilgisi surekli gozunun onunde durmasin. Goz simgesiyle aciliyor.
  const showPool = !!settings().showPoolProgress;
  const poolText = showPool
    ? t('poolProgress', { done: progress.done, total: progress.total })
    : t('hiddenProgress');
  const runInfo = game.runSize === Infinity
    ? poolText
    : `${Math.min(game.runPlayed + (game.round ? 1 : 0), game.runTarget)} / ${game.runTarget} · ${poolText}`;

  const eyeBtn = h('button.eyebtn', {
    type: 'button',
    'aria-label': showPool ? t('hideProgress') : t('showProgress'),
    title: showPool ? t('hideProgress') : t('showProgress'),
  }, icon(showPool ? 'eye' : 'eyeOff', 14));
  eyeBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    setSetting('showPoolProgress', !showPool);
    build();
  });

  const topbar = h('div.topbar',
    (() => {
      const b = h('button.iconbtn', { type: 'button', 'aria-label': t('back') }, icon('back', 18));
      b.addEventListener('click', () => { player.stop(); ctx.go('home'); });
      return b;
    })(),
    h('div.grow',
      h('h2', game.pool.name),
      h('div.sub',
        h('span', runInfo),
        eyeBtn,
        game.round && game.round.isPreview ? h('span.faint', ' · ' + (lang() === 'en' ? 'preview' : 'onizleme')) : null,
      ),
    ),
    game.runScore > 0 ? h('div.runtally', h('span.n', fmtScore(game.runScore)), h('span.u', t('points'))) : null,
    (() => { const b = h('button.iconbtn', { type: 'button', 'aria-label': t('stats') }, icon('stats', 18)); b.addEventListener('click', () => ctx.openStats()); return b; })(),
    (() => { const b = h('button.iconbtn', { type: 'button', 'aria-label': t('settings') }, icon('settings', 18)); b.addEventListener('click', () => ctx.openSettings()); return b; })(),
  );

  /* run ozeti */
  if (summary) {
    mount(root, h('div.screen', topbar, summaryPanel()));
    return;
  }

  /* havuz bitti */
  if (!game.round && game.finished) {
    const again = h('button.btn.primary.block.mt-lg', { type: 'button' }, icon('refresh', 18), t('playAgain'));
    again.addEventListener('click', () => { game.resetPool(); startRound(); });
    const home = h('button.btn.ghost.block.mt', { type: 'button' }, t('back'));
    home.addEventListener('click', () => ctx.go('home'));
    mount(root, h('div.screen', topbar,
      h('div.empty-state',
        h('div.es-title', t('poolFinished')),
        h('div.es-sub', t('poolFinishedDesc'))),
      again, home));
    return;
  }

  /* hicbir sarki yuklenemedi - sonsuz donen carka birakmayalim */
  if (!game.round && loadFailed) {
    const retry = h('button.btn.primary.block.mt-lg', { type: 'button' }, icon('refresh', 18), t('retry'));
    retry.addEventListener('click', () => { loadFailed = false; build(); startRound(); });
    const home = h('button.btn.ghost.block.mt', { type: 'button' }, t('back'));
    home.addEventListener('click', () => ctx.go('home'));
    mount(root, h('div.screen', topbar,
      h('div.empty-state', h('div', t('poolTooSmall'))), retry, home));
    return;
  }

  /* yukleniyor */
  if (!game.round) {
    mount(root, h('div.screen', topbar, h('div.loading-state', h('div.spinner'), h('div', t('loading')))));
    return;
  }

  const round = game.round;
  const over = round.status !== 'playing';

  const playBtn = h('button.playbtn', { type: 'button', 'aria-label': t('play') });
  refs.playBtn = playBtn;
  playBtn.addEventListener('click', () => doPlay());

  const screen = h('div.screen', topbar);

  if (over) {
    screen.appendChild(revealPanel());
    mount(root, screen);
    updatePlayBtn();
    return;
  }

  // Dalga formu hem "bu bir ses" bilgisini hem de "ne kadarini duydun"u tek
  // bir ogede anlatiyor; eski plak + ayri asama cubugu ikilisinin yerini aliyor.
  screen.appendChild(h('div.stagewrap',
    waveform(),
    h('div.playzone',
      playBtn,
      h('div.readout',
        h('div.cliplen', fmtClip(game.currentDuration)),
        h('div.cliphint', playing ? t('listening') : t('tapToPlay')),
      ),
    ),
  ));
  screen.appendChild(guessRows());

  if (!box) {
    box = createSearchBox({
      index: game.index,
      placeholder: t('guessPlaceholder'),
      onSubmit: (track) => doGuess(track),
    });
  } else {
    box.setIndex(game.index);
  }
  screen.appendChild(box.el);

  const next = game.nextDuration;
  const skipBtn = h('button.btn', { type: 'button' },
    next ? t('skip', { t: '+' + fmtClip(next - game.currentDuration) }) : t('skipLast'));
  skipBtn.addEventListener('click', doSkip);

  const guessBtn = h('button.btn.primary', { type: 'button' }, t('guessSubmit'));
  guessBtn.addEventListener('click', () => {
    if (!box.submit()) toast(t('pickFromList'), '', 1800);
  });

  screen.appendChild(h('div.row', skipBtn, guessBtn));
  mount(root, screen);
  updatePlayBtn();

  if (window.matchMedia('(min-width: 720px)').matches) box.focus();

  const lp = store.get('lastPool', null);
  if (lp && lp.id === game.pool.id) store.set('lastPool', { ...lp, done: progress.done, total: progress.total });
}
