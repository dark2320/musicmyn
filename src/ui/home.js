/** Ana ekran: kaynak secimi -> havuz secimi -> lobi. */

import { h, icon, mount, clear } from '../lib/dom.js';
import { t } from '../i18n.js';
import { toast, confirmDialog } from './overlay.js';
import { openDiagnose } from './panels.js';
import { settings, setSetting, CLIP_START_MODES, RUN_SIZES } from '../config.js';
import * as auth from '../sources/spotifyAuth.js';
import * as sp from '../sources/spotifyApi.js';
import * as packs from '../sources/packs.js';
import { player } from '../audio/player.js';
import { isSoundCloudUrl } from '../audio/soundcloudEngine.js';
import * as store from '../lib/store.js';
import { fold, fmtClip } from '../lib/text.js';
import { hashSeed } from '../lib/store.js';

let ctx = null;
let root = null;
let view = { name: 'root' };

export function renderHome(container, context) {
  ctx = context;
  root = container;
  if (context.resetView) view = { name: 'root' };
  draw();
}

function go(name, params = {}) {
  view = { name, ...params };
  draw();
}

/* ------------------------------ ortak parcalar ------------------------------ */

function topbar(title, subtitle, onBack) {
  return h('div.topbar',
    onBack ? (() => {
      const b = h('button.iconbtn', { type: 'button', 'aria-label': t('back') }, icon('back', 18));
      b.addEventListener('click', onBack);
      return b;
    })() : null,
    h('div.grow', h('h2', title), subtitle ? h('div.sub', subtitle) : null),
    (() => {
      const b = h('button.iconbtn', { type: 'button', 'aria-label': t('leaderboard') }, icon('trophy', 18));
      b.addEventListener('click', () => ctx.openLeaderboard());
      return b;
    })(),
    (() => {
      const b = h('button.iconbtn', { type: 'button', 'aria-label': t('stats') }, icon('stats', 18));
      b.addEventListener('click', () => ctx.openStats());
      return b;
    })(),
    (() => {
      const b = h('button.iconbtn', { type: 'button', 'aria-label': t('settings') }, icon('settings', 18));
      b.addEventListener('click', () => ctx.openSettings(() => draw()));
      return b;
    })(),
  );
}

function card({ ico, iconClass, thumb, round, title, desc, onClick, disabled }) {
  const el = h('button.card' + (disabled ? '.disabled' : ''), { type: 'button' },
    thumb
      ? h('img.thumb' + (round ? '.round' : ''), { src: thumb, alt: '', loading: 'lazy' })
      : h('div.ico' + (iconClass ? '.' + iconClass : ''), icon(ico || 'music', 22)),
    h('div.body', h('div.title', title), desc ? h('div.desc', desc) : null),
    h('div.chev', icon('back', 16, true)),
  );
  el.querySelector('.chev svg').style.transform = 'rotate(180deg)';
  if (onClick && !disabled) el.addEventListener('click', onClick);
  return el;
}

function loading(text) {
  return h('div.loading-state', h('div.spinner'), h('div', text || t('loading')));
}

/* --------------------------------- cizim --------------------------------- */

function draw() {
  switch (view.name) {
    case 'root': return drawRoot();
    case 'spotify': return drawSpotifyMenu();
    case 'playlists': return drawPlaylists();
    case 'artists': return drawArtists();
    case 'packs': return drawPacks();
    case 'link': return drawLinkInput();
    case 'sc': return drawSoundCloud();
    case 'loading': return mount(root, h('div.screen', topbar(view.title, null, () => go(view.backTo || 'root')), loading(view.text)));
    case 'lobby': return drawLobby();
    default: return drawRoot();
  }
}

/* --------------------------------- kok --------------------------------- */

function drawRoot() {
  const connected = auth.isConnected();
  const last = store.get('lastPool', null);

  const screen = h('div.screen',
    h('div.topbar',
      h('div.grow'),
      (() => { const b = h('button.iconbtn', { type: 'button', 'aria-label': t('leaderboard') }, icon('trophy', 18)); b.addEventListener('click', () => ctx.openLeaderboard()); return b; })(),
      (() => { const b = h('button.iconbtn', { type: 'button', 'aria-label': t('stats') }, icon('stats', 18)); b.addEventListener('click', () => ctx.openStats()); return b; })(),
      (() => { const b = h('button.iconbtn', { type: 'button', 'aria-label': t('settings') }, icon('settings', 18)); b.addEventListener('click', () => ctx.openSettings(() => draw())); return b; })(),
    ),
    h('div.brand',
      h('h1', 'Musicmyn', h('span.dot')),
      h('div.tagline', t('tagline')),
    ),
  );

  if (last && last.id) {
    const resume = card({
      ico: 'refresh',
      title: last.name,
      desc: t('poolProgress', { done: last.done || 0, total: last.total || 0 }),
      onClick: () => reopenLast(last),
    });
    screen.appendChild(h('div.label', lang0('Kaldigin yerden', 'Continue')));
    screen.appendChild(h('div.cards', resume));
  }

  // Albüm studyosu ayri bir MOD, bir "sarki kaynagi" degil - o yuzden kaynak
  // listesinin icine karismiyor, kendi bolumunde duruyor.
  screen.appendChild(h('div.label', t('albumModeLabel')));
  screen.appendChild(h('div.cards',
    card({
      ico: 'package', iconClass: 'personal',
      title: t('albumMode'),
      desc: connected ? t('albumModeDesc') : t('connectSpotify'),
      onClick: () => (connected ? ctx.go('album', { resetAlbumView: true }) : startSpotifyLogin()),
    }),
  ));

  screen.appendChild(h('div.label', t('chooseSource')));
  screen.appendChild(h('div.cards',
    card({
      ico: 'heart', iconClass: 'personal',
      title: t('sourcePersonal'),
      desc: t('sourcePersonalDesc'),
      onClick: () => (connected ? loadPersonalMix() : startSpotifyLogin()),
    }),
    card({
      ico: 'spotify', iconClass: 'spotify',
      title: t('sourceSpotify'),
      desc: connected ? t('sourceSpotifyDesc') : t('connectSpotify'),
      onClick: () => (connected ? go('spotify') : startSpotifyLogin()),
    }),
    card({
      ico: 'package',
      title: t('sourcePacks'),
      desc: t('sourcePacksDesc'),
      onClick: () => go('packs'),
    }),
    card({
      ico: 'mic',
      title: t('sourceArtist'),
      desc: t('sourceArtistDesc'),
      onClick: () => (connected ? go('artists') : startSpotifyLogin()),
    }),
    card({
      ico: 'link',
      title: t('sourcePlaylist'),
      desc: t('sourcePlaylistDesc'),
      onClick: () => (connected ? go('link') : startSpotifyLogin()),
    }),
    card({
      ico: 'soundcloud', iconClass: 'sc',
      title: t('sourceSoundcloud'),
      desc: t('sourceSoundcloudDesc'),
      onClick: () => go('sc'),
    }),
  ));

  screen.appendChild(h('div.spacer'));
  screen.appendChild(h('div.footnote',
    connected
      ? h('span.pill.ok', icon('check', 12), t('connectedAs', { name: (store.get('spotify:profile', {}) || {}).display_name || 'Spotify' }))
      : h('span.faint', lang0('Giris yapmadan hazir paketlerle oynayabilirsin.', 'You can play built-in packs without signing in.')),
  ));

  mount(root, screen);
}

function lang0(tr, en) {
  return settings().lang === 'en' ? en : tr;
}

async function startSpotifyLogin() {
  if (!auth.clientId()) {
    toast(t('clientIdMissing'), 'err', 5000);
    ctx.openSettings(() => draw());
    return;
  }
  try { await auth.login('home'); } catch { toast(t('errAuth'), 'err'); }
}

/* ------------------------------ Spotify menu ------------------------------ */

function drawSpotifyMenu() {
  const screen = h('div.screen',
    topbar(t('sourceSpotify'), null, () => go('root')),
    h('div.cards',
      card({ ico: 'heart', title: t('likedSongs'), desc: lang0('Kutuphanendeki tum begenilen sarkilar', 'Every song in your library'), onClick: () => loadPool('sp:liked', t('likedSongs'), (p) => sp.likedSongs(p)) }),
      card({ ico: 'list', title: t('myPlaylists'), desc: lang0('Kendi calma listelerinden sec', 'Pick one of your playlists'), onClick: () => go('playlists') }),
      card({ ico: 'trophy', title: `${t('topTracks')} — ${t('topShort')}`, onClick: () => loadPool('sp:top:short_term', `${t('topTracks')} (${t('topShort')})`, () => sp.topTracks('short_term')) }),
      card({ ico: 'trophy', title: `${t('topTracks')} — ${t('topMedium')}`, onClick: () => loadPool('sp:top:medium_term', `${t('topTracks')} (${t('topMedium')})`, () => sp.topTracks('medium_term')) }),
      card({ ico: 'trophy', title: `${t('topTracks')} — ${t('topLong')}`, onClick: () => loadPool('sp:top:long_term', `${t('topTracks')} (${t('topLong')})`, () => sp.topTracks('long_term')) }),
      card({ ico: 'package', title: t('savedAlbums'), desc: lang0('Kayitli albumlerindeki tum parcalar', 'All tracks from your saved albums'), onClick: () => loadPool('sp:albums', t('savedAlbums'), (p) => sp.savedAlbums(p)) }),
      card({ ico: 'mic', title: t('sourceArtist'), desc: t('sourceArtistDesc'), onClick: () => go('artists') }),
    ),
  );
  mount(root, screen);
}

/* ------------------------------ calma listeleri ------------------------------ */

let playlistCache = null;

/**
 * Liste baskasina mi ait?
 * Sahibi bilinmiyorsa `false` doner - emin olmadigimiz bir sey icin
 * "sahibi izin vermiyor" demek yanlis yonlendirir.
 */
function isForeign(ownerId) {
  const me = store.get('spotify:profile', null);
  return !!(ownerId && me && me.id && ownerId !== me.id);
}

function drawPlaylists() {
  const screen = h('div.screen', topbar(t('myPlaylists'), null, () => go('spotify')));
  const listEl = h('div.cards.scroll-list');
  const filter = h('input.search-input', { type: 'text', placeholder: t('searchPlaylists'), autocomplete: 'off' });
  screen.appendChild(h('div.search', { style: { marginBottom: '14px' } }, filter));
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
        // count null olabilir ("bilinmiyor"); o zaman sayiyi hic yazmiyoruz.
        desc: (typeof p.count === 'number' ? t('tracks', { n: p.count }) + (p.owner ? ' · ' : '') : '')
          + (p.owner || ''),
        onClick: () => loadPool(`sp:pl:${p.id}`, p.name, (prog) => sp.playlistTracks(p.id, prog), p.art,
          { playlist: true, foreign: isForeign(p.ownerId) }),
      }));
    }
  };

  filter.addEventListener('input', () => { if (playlistCache) render(playlistCache); });

  const fetchList = () => {
    mount(listEl, loading());
    sp.myPlaylists()
      .then((items) => {
        // `count === null` = Spotify sayiyi vermedi (yeni "items" seklinde
        // /me/playlists sayaci bos gelebiliyor). Bunu 0 sanip elemek TUM
        // listelerin kaybolmasina yol aciyordu - yalnizca kesin 0 olanlari at.
        playlistCache = items.filter((p) => p && p.id && p.count !== 0);
        if (!playlistCache.length) {
          clear(listEl);
          listEl.appendChild(h('div.empty-state',
            h('div', lang0('Icinde sarki olan bir calma listen bulunamadi.',
              'No playlist with tracks was found.')),
          ));
          return;
        }
        render(playlistCache);
      })
      .catch((err) => {
        // Hatayi gizlemek yerine tam metniyle gosteriyoruz; Spotify'in
        // 403/400 mesajlari sorunun ne oldugunu dogrudan soyluyor.
        clear(listEl);
        const retry = h('button.btn.primary.mt', { type: 'button' }, icon('refresh', 16), t('retry'));
        retry.addEventListener('click', fetchList);
        listEl.appendChild(h('div.empty-state',
          h('div', t('errLoadPool')),
          h('div.tiny.mt', { style: { opacity: '.8', wordBreak: 'break-word' } }, String(err.message || err)),
          retry,
        ));
      });
  };

  if (playlistCache) { render(playlistCache); return; }
  fetchList();
}

/* --------------------------------- sanatci --------------------------------- */

function drawArtists() {
  const screen = h('div.screen', topbar(t('sourceArtist'), null, () => go('root')));
  const input = h('input.search-input', { type: 'text', placeholder: t('searchArtist'), autocomplete: 'off' });
  const listEl = h('div.cards.scroll-list');

  // Feature secimi: sanatci secmeden ONCE, cunku havuzun icerigini belirliyor.
  let withFeatures = !!settings().artistIncludeFeatures;
  const featSeg = h('div.seg');
  for (const opt of [{ v: false, l: t('artistOwnOnly') }, { v: true, l: t('artistWithFeatures') }]) {
    const b = h('button', { type: 'button', class: opt.v === withFeatures ? 'on' : '' }, opt.l);
    b.addEventListener('click', () => {
      withFeatures = opt.v;
      setSetting('artistIncludeFeatures', opt.v);
      Array.from(featSeg.children).forEach((c) => c.classList.remove('on'));
      b.classList.add('on');
    });
    featSeg.appendChild(b);
  }
  screen.appendChild(h('div.field',
    h('label', t('artistFeatures')),
    featSeg,
    h('div.help', t('artistFeaturesHint')),
  ));

  screen.appendChild(h('div.search', { style: { marginBottom: '14px' } }, input));
  screen.appendChild(listEl);
  mount(root, screen);
  input.focus();

  const openArtist = (a) => loadPool(
    `sp:artist:${a.id}${withFeatures ? ':feat' : ''}`,
    a.name + (withFeatures ? ' + feat.' : ''),
    (prog) => sp.artistTracks(a.id, a.name, prog, { includeFeatures: withFeatures }),
    a.art,
  );

  const showArtists = (items) => {
    clear(listEl);
    if (!items.length) { listEl.appendChild(h('div.empty-state', lang0('Sonuc yok', 'No results'))); return; }
    for (const a of items) {
      listEl.appendChild(card({
        thumb: a.art, round: true, title: a.name,
        desc: a.followers ? new Intl.NumberFormat(settings().lang === 'en' ? 'en' : 'tr').format(a.followers) + ' ' + lang0('takipci', 'followers') : '',
        onClick: () => openArtist(a),
      }));
    }
  };

  let timer = null;
  input.addEventListener('input', () => {
    clearTimeout(timer);
    const q = input.value.trim();
    if (!q) { clear(listEl); loadFollowed(); return; }
    // Uzak arama: her tusta istek atmamak icin kucuk bir bekleme.
    timer = setTimeout(() => {
      // Kota bitmis olabilir; "ag hatasi" demek kullaniciyi yanlis yere baktirir.
      sp.searchArtists(q).then(showArtists).catch((err) => {
        toast(sp.classifyError(err) === 'QUOTA' ? t('errQuota') : t('errNetwork'), 'err', 7000);
      });
    }, 260);
  });

  const loadFollowed = () => {
    mount(listEl, loading());
    sp.followedArtists()
      .then((items) => {
        clear(listEl);
        if (items.length) listEl.appendChild(h('div.label', t('followedArtists')));
        showArtistsInto(listEl, items);
      })
      .catch(() => clear(listEl));
  };
  const showArtistsInto = (target, items) => {
    for (const a of items) {
      target.appendChild(card({ thumb: a.art, round: true, title: a.name, onClick: () => openArtist(a) }));
    }
  };
  loadFollowed();
}

/* ------------------------------ hazir paketler ------------------------------ */

function drawPacks() {
  const screen = h('div.screen', topbar(t('sourcePacks'), null, () => go('root')));
  const listEl = h('div.cards');
  screen.appendChild(listEl);
  mount(root, screen);
  mount(listEl, loading());

  packs.listPacks().then((list) => {
    clear(listEl);
    (list.packs || []).forEach((p, i) => {
      const name = settings().lang === 'en' && p.nameEn ? p.nameEn : p.name;
      // Emoji yerine numarali monogram: paketler bir katalog gibi okunuyor.
      const el = h('button.card', { type: 'button' },
        h('div.ico.mono', String(i + 1).padStart(2, '0')),
        h('div.body', h('div.title', name), h('div.desc', t('tracks', { n: p.count }))),
        h('div.chev', icon('back', 16)),
      );
      el.querySelector('.chev svg').style.transform = 'rotate(180deg)';
      el.addEventListener('click', () => loadPool(`pack:${p.id}`, name, async () => (await packs.loadPack(p.id)).tracks));
      listEl.appendChild(el);
    });
  }).catch((err) => {
    clear(listEl);
    listEl.appendChild(h('div.empty-state', t('errLoadPool'), h('div.tiny.mt', String(err.message || err))));
  });
}

/* ------------------------------ liste baglantisi ------------------------------ */

function drawLinkInput() {
  const input = h('input.search-input', { type: 'text', placeholder: 'https://open.spotify.com/playlist/...', autocomplete: 'off' });
  const btn = h('button.btn.primary.block.mt', { type: 'button' }, t('play'));
  const submit = async () => {
    const id = sp.parsePlaylistId(input.value);
    if (!id) { toast(lang0('Gecerli bir calma listesi baglantisi gir.', 'Enter a valid playlist link.'), 'err'); return; }
    // Meta veri 403/404 verse bile parcalari denemeye deger: Spotify bazen
    // listenin kendisini kapatirken parcalarina izin veriyor.
    const editorial = sp.isSpotifyOwnedPlaylist(id);
    const meta = await sp.playlistMetaSafe(id);
    await loadPool(
      `sp:pl:${id}`,
      meta.name || lang0('Calma listesi', 'Playlist'),
      (prog) => sp.playlistTracks(id, prog),
      meta.art,
      { playlist: true, editorial, foreign: isForeign(meta.ownerId) },
    );
  };
  btn.addEventListener('click', submit);
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') submit(); });

  mount(root, h('div.screen',
    topbar(t('sourcePlaylist'), null, () => go('root')),
    h('div.search', input),
    btn,
    h('div.footnote', lang0(
      'Not: Spotify editoryal listeleri (Bugunun En Iyileri gibi) API uzerinden kapatildi; kullanici listeleri calisir.',
      'Note: Spotify blocked editorial playlists via API; user-made playlists work.',
    )),
  ));
  input.focus();
}

/* -------------------------------- SoundCloud -------------------------------- */

function drawSoundCloud() {
  const input = h('input.search-input', { type: 'url', value: settings().soundcloudUrl || '', placeholder: 'https://soundcloud.com/kullanici/sets/liste', autocomplete: 'off' });
  const btn = h('button.btn.primary.block.mt', { type: 'button' }, t('play'));
  const submit = async () => {
    const url = input.value.trim();
    if (!isSoundCloudUrl(url)) { toast(t('errScUrl'), 'err'); return; }
    setSetting('soundcloudUrl', url);
    go('loading', { title: 'SoundCloud', text: t('preparing'), backTo: 'sc' });
    try {
      const sc = await player.getSoundCloud();
      const tracks = await sc.loadPlaylist(url);
      if (!tracks.length) { toast(t('errEmptyPool'), 'err'); go('sc'); return; }
      const name = url.replace(/^https?:\/\/(www\.)?soundcloud\.com\//, '').replace(/\/sets\//, ' / ');
      openLobby({ id: 'sc:' + hashSeed(url), name, tracks, source: 'soundcloud', art: tracks[0] && tracks[0].art, backTo: 'sc' });
    } catch (err) {
      toast(t('errScLoad') + ' ' + (err.message || ''), 'err', 5000);
      go('sc');
    }
  };
  btn.addEventListener('click', submit);
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') submit(); });

  mount(root, h('div.screen',
    topbar(t('sourceSoundcloud'), null, () => go('root')),
    h('div.search', input),
    btn,
    h('div.footnote', lang0(
      'Herkese acik bir SoundCloud "set" baglantisi yapistir. Resmi Widget API kullanildigi icin anahtar gerekmiyor.',
      'Paste a public SoundCloud set link. Uses the official Widget API, no key needed.',
    )),
  ));
  input.focus();
}

/* --------------------------------- havuz yukleme --------------------------------- */

/** %70 en cok dinlenenler + %30 en sevilen 3 sanatcidan rastgele. */
async function loadPersonalMix() {
  go('loading', { title: t('sourcePersonal'), text: t('personalBuilding'), backTo: 'root' });
  const textEl = () => root.querySelector('.loading-state > div:last-child');
  try {
    const mix = await sp.personalMix((n) => {
      const el = textEl();
      if (el) el.textContent = t('preparingN', { n });
    });
    if (!mix.tracks.length) { toast(t('errEmptyPool'), 'err'); go('root'); return; }
    openLobby({
      id: 'sp:personal',
      name: t('sourcePersonal'),
      tracks: mix.tracks,
      source: 'spotify',
      art: (mix.artists[0] && mix.artists[0].art) || null,
      note: t('personalArtists', { names: mix.artists.map((a) => a.name).join(', ') }),
    });
  } catch (err) {
    toast(t('errLoadPool') + ' — ' + (err.message || err), 'err', 7000);
    go('root');
  }
}

/**
 * Spotify hatasini kullaniciya anlatilabilir metne cevirir.
 * 403 iki cok farkli sey olabiliyor: editoryal liste engeli (cozumu yok,
 * baska bir sey oynanmali) ya da izin/oturum sorunu (cozumu yeniden baglanmak).
 * Ikisini ayirmadan gosterirsek kullanici yanlis yere bakiyor.
 */
function explain(err, ctxInfo = {}) {
  switch (sp.classifyError(err)) {
    case 'FORBIDDEN':
      if (ctxInfo.editorial) return t('errEditorial');
      // Olculdu: kullanicinin KENDI listelerinin hepsi calisiyor, baskalarinin
      // listelerinin cogu 403 veriyor (herkese acik olsalar bile). Bu, liste
      // sahibinin tarafindaki bir kisit - izin yenilemek hicbir sey degistirmez.
      if (ctxInfo.foreign) return t('errPlaylistForeign');
      if (ctxInfo.playlist) return t('errForbidden');
      return t('errForbiddenGeneric');
    case 'NOT_FOUND': return ctxInfo.editorial ? t('errEditorial') : t('errNotFound');
    case 'AUTH': return t('errAuthExpired');
    case 'QUOTA': return t('errQuota');
    case 'RATE': return t('errRate');
    default: return String((err && err.spotifyMessage) || (err && err.message) || err);
  }
}

/** Hata ekrani: aciklama + eylem + teknik ayrinti. */
function showLoadError(err, retryFn, backTo, ctxInfo = {}) {
  // Spotify'in KENDI mesajini her zaman goster. Onu hazir bir aciklamayla
  // degistirmek, 403'un sebebini aylarca yanlis yerde aratti.
  const detail = [
    err && err.status ? `Spotify ${err.status} — ${err.spotifyMessage || err.message || ''}` : '',
    (err && err.endpoint) ? err.endpoint + (err.query || '') : '',
  ].filter(Boolean).join('\n');
  const cls = sp.classifyError(err);

  const actions = [];
  if (ctxInfo.editorial) {
    const toArtist = h('button.btn.primary.block', { type: 'button' }, icon('mic', 16), t('goArtistMode'));
    toArtist.addEventListener('click', () => go('artists'));
    actions.push(toArtist);
  } else {
    const retry = h('button.btn.primary.block', { type: 'button' }, icon('refresh', 16), t('retry'));
    retry.addEventListener('click', retryFn);
    actions.push(retry);
  }
  if (cls === 'FORBIDDEN' && !ctxInfo.editorial) {
    const diag = h('button.btn.block.mt', { type: 'button' }, icon('stats', 16), t('diagnose'));
    diag.addEventListener('click', () => openDiagnose());
    actions.push(diag);
  }
  const back = h('button.btn.ghost.block.mt', { type: 'button' }, t('back'));
  back.addEventListener('click', () => go(backTo || 'root'));
  actions.push(back);

  mount(root, h('div.screen',
    topbar(t('errLoadPool'), null, () => go(backTo || 'root')),
    h('div.empty-state',
      h('div.es-title', t('errLoadPool')),
      h('div.es-sub', { style: { maxWidth: '48ch', margin: '12px auto 0', textAlign: 'left' } }, explain(err, ctxInfo)),
      detail ? h('div.codebox', { style: { marginTop: '14px', textAlign: 'left' } }, h('span', detail)) : null,
    ),
    ...actions,
  ));
}

async function loadPool(id, name, fetcher, art, ctxInfo = {}) {
  const backTo = view.name === 'loading' ? 'root' : view.name;
  go('loading', { title: name, text: t('preparing'), backTo });
  const textEl = () => root.querySelector('.loading-state > div:last-child');
  try {
    // Ilerleme geri cagrisi hem sarki sayisini hem de (varsa) album tarama
    // adimini gosteriyor - buyuk sanatci arsivlerinde bekleme sessiz kalmasin.
    const tracks = await fetcher((n, step) => {
      const el = textEl();
      if (!el) return;
      el.textContent = step && step.total
        ? t('loadingAlbums', { done: step.done, total: step.total, n })
        : t('preparingN', { n });
    });
    if (!tracks || !tracks.length) { toast(t('errEmptyPool'), 'err'); go('root'); return; }
    if (tracks.partialErrors) toast(t('errPartial', { n: tracks.partialErrors }), '', 4500);
    openLobby({ id, name, tracks, source: tracks[0].source || 'spotify', art });
  } catch (err) {
    console.error('[musicmyn] havuz yuklenemedi', err);
    showLoadError(err, () => loadPool(id, name, fetcher, art, ctxInfo), backTo, ctxInfo);
  }
}

async function reopenLast(last) {
  if (last.kind === 'pack') {
    loadPool(last.id, last.name, async () => (await packs.loadPack(last.packId)).tracks);
  } else if (last.kind === 'playlist') {
    loadPool(last.id, last.name, (p) => sp.playlistTracks(last.refId, p), last.art);
  } else if (last.kind === 'artist') {
    const feat = String(last.id).endsWith(':feat');
    const name = String(last.name).replace(/ \+ feat\.$/, '');
    loadPool(last.id, last.name, (p) => sp.artistTracks(last.refId, name, p, { includeFeatures: feat }), last.art);
  } else if (last.kind === 'liked') {
    loadPool(last.id, last.name, (p) => sp.likedSongs(p));
  } else if (last.kind === 'top') {
    loadPool(last.id, last.name, () => sp.topTracks(last.refId));
  } else if (last.kind === 'albums') {
    loadPool(last.id, last.name, (p) => sp.savedAlbums(p));
  } else if (last.kind === 'personal') {
    loadPersonalMix();
  } else {
    go('root');
  }
}

function rememberPool(pool, progress) {
  const parts = pool.id.split(':');
  let kind = 'other', refId = null, packId = null;
  if (parts[0] === 'pack') { kind = 'pack'; packId = parts[1]; }
  else if (parts[1] === 'personal') { kind = 'personal'; }
  else if (parts[1] === 'pl') { kind = 'playlist'; refId = parts[2]; }
  else if (parts[1] === 'artist') { kind = 'artist'; refId = parts[2]; }
  else if (parts[1] === 'liked') { kind = 'liked'; }
  else if (parts[1] === 'top') { kind = 'top'; refId = parts[2]; }
  else if (parts[1] === 'albums') { kind = 'albums'; }
  store.set('lastPool', {
    id: pool.id, name: pool.name, kind, refId, packId, art: pool.art || null,
    done: progress.done, total: progress.total,
  });
}

/* --------------------------------- lobi --------------------------------- */

function openLobby(pool) {
  view = { name: 'lobby', pool };
  draw();
}

function drawLobby() {
  const pool = view.pool;
  const s = settings();
  const bag = store.get(`bag:${pool.id}`, null);
  const valid = new Set(pool.tracks.map((x) => x.id));
  const remaining = bag && Array.isArray(bag.remaining) ? bag.remaining.filter((x) => valid.has(x)).length : pool.tracks.length;
  const done = Math.max(0, pool.tracks.length - remaining);
  rememberPool(pool, { done, total: pool.tracks.length });

  let clipStart = s.clipStart;
  // Ayarda Infinity JSON'a 'all' olarak yaziliyor (JSON Infinity tasiyamaz).
  let runSize = s.runSize === 'all' ? Infinity : Number(s.runSize);
  if (!RUN_SIZES.some((r) => r === runSize)) runSize = RUN_SIZES[0];

  const screen = h('div.screen', topbar(pool.name, t('tracks', { n: pool.tracks.length }), () => go(pool.backTo || 'root')));

  screen.appendChild(h('div.center',
    pool.art ? h('img.lobby-art', { src: pool.art, alt: '' }) : null,
    h('div.mt',
      h('span.pill' + (done ? '.accent' : ''),
        done ? t('poolProgress', { done, total: pool.tracks.length }) : t('poolFresh')),
    ),
    pool.note ? h('div.tiny.faint.mt', pool.note) : null,
  ));

  /* kac sarki oynanacak */
  screen.appendChild(h('div.label', t('runSize')));
  const runHint = h('div.tiny.faint.center', { style: { marginTop: '8px' } }, '');
  const runSeg = h('div.seg');
  const paintHint = () => {
    runHint.textContent = runSize === Infinity
      ? t('runSizeHintAll')
      : t('runSizeHint', { n: Math.min(runSize, Math.max(1, remaining)) });
  };
  for (const size of RUN_SIZES) {
    const label = size === Infinity ? t('runSizeAll') : String(size);
    const b = h('button', { type: 'button', class: size === runSize ? 'on' : '' }, label);
    b.addEventListener('click', () => {
      runSize = size;
      setSetting('runSize', size === Infinity ? 'all' : size);
      Array.from(runSeg.children).forEach((c) => c.classList.remove('on'));
      b.classList.add('on');
      paintHint();
    });
    runSeg.appendChild(b);
  }
  paintHint();
  screen.appendChild(runSeg);
  screen.appendChild(runHint);

  /* klip baslangici */
  screen.appendChild(h('div.label', t('clipStart')));
  const opts = h('div.opts');
  const meta = {
    start: [t('clipStartStart'), t('clipStartStartDesc')],
    hook: [t('clipStartHook'), t('clipStartHookDesc')],
    random: [t('clipStartRandom'), t('clipStartRandomDesc')],
  };
  for (const mode of CLIP_START_MODES) {
    const o = h('button.opt' + (clipStart === mode ? '.on' : ''), { type: 'button', dataset: { mode } },
      h('div.dot'), h('div', h('div.t', meta[mode][0]), h('div.d', meta[mode][1])));
    o.addEventListener('click', () => {
      clipStart = mode;
      setSetting('clipStart', mode);
      Array.from(opts.children).forEach((c) => c.classList.toggle('on', c.dataset.mode === mode));
    });
    opts.appendChild(o);
  }
  screen.appendChild(opts);

  /* merdiven */
  screen.appendChild(h('div.label', t('ladder')));
  screen.appendChild(h('div.center',
    h('div', { style: { display: 'flex', gap: '6px', justifyContent: 'center', flexWrap: 'wrap' } },
      ...s.stages.map((ms, i) => h('span.pill' + (i === 0 ? '.accent' : ''), fmtClip(ms))),
      h('span.pill', lang0('aciklama', 'reveal')),
    ),
  ));

  screen.appendChild(h('div.spacer'));

  const start = h('button.btn.primary.block', { type: 'button' }, icon('play', 18), t('startGame'));
  start.addEventListener('click', () => {
    store.set('lastPool', { ...(store.get('lastPool', {}) || {}), done, total: pool.tracks.length });
    ctx.startGame(pool, { clipStart, runSize });
  });
  screen.appendChild(start);

  // Sifirlama her zaman gorunur: oyuncu run'a baslamadan once havuzu
  // temizleyebilmeli. Ilerleme yoksa dugme sonuk ve pasif.
  const reset = h('button.btn.ghost.block.mt', { type: 'button' }, icon('refresh', 16), t('resetPool'));
  reset.disabled = done === 0;
  reset.addEventListener('click', async () => {
    if (!await confirmDialog({
      title: t('resetPool'),
      message: lang0(
        `Bu havuzdaki ${done} sarkilik ilerleme silinecek ve havuzdaki tum ${pool.tracks.length} sarki yeniden cikabilir hale gelecek.`,
        `Progress for ${done} songs will be cleared; all ${pool.tracks.length} songs become available again.`),
      confirmText: t('resetPool'),
      danger: true,
    })) return;
    store.del(`bag:${pool.id}`);
    // Calinamadigi icin elenmis sarkilar da geri gelsin - belki artik bulunur.
    store.del(`dead:${pool.id}`);
    draw();
  });
  screen.appendChild(reset);

  mount(root, screen);
}
