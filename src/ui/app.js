/** Ekran yonlendirici ve uygulama kabugu. */

import { h, mount, $ } from '../lib/dom.js';
import { renderHome } from './home.js';
import { renderPlay, teardownPlay } from './play.js';
import { renderAlbum, teardownAlbum } from './album.js';
import { openSettings, openStats, openLeaderboard } from './panels.js';
import { Game } from '../game/game.js';
import { player } from '../audio/player.js';
import { settings } from '../config.js';
import { t } from '../i18n.js';

let root = null;
let screen = 'home';
let game = null;

export const ctx = {
  go(name, params) {
    if (screen === 'play' && name !== 'play') { teardownPlay(); game = null; }
    // Albüm modundan cikarken devam eden tur taramasi ve dinletme durdurulmali;
    // yoksa arka planda calan bir klip ana ekrana tasiyor.
    if (screen === 'album' && name !== 'album') teardownAlbum();
    screen = name;
    render(params);
  },
  openSettings(onChanged) {
    openSettings((what) => {
      if (what === 'lang') render();
      if (onChanged) onChanged(what);
    });
  },
  openStats,
  openLeaderboard,
  startGame(pool, options) {
    // Ilk kullanici dokunusu burasi: ses baglamlarini simdi acmaliyiz,
    // yoksa tarayici otomatik oynatma politikasi ilk klibi engelliyor.
    player.setVolume(settings().volume);
    player.unlock();
    game = new Game(pool, options);
    screen = 'play';
    // Hata ayiklama kolayligi: konsoldan __musicmyn.game ile duruma bakilabilir.
    window.__musicmyn = { game, player, ctx };
    render();
  },
};

export const debugState = () => ({ screen, hasGame: !!game });

export function render(params) {
  if (!root) root = $('#app');
  if (screen === 'play' && game) return renderPlay(root, ctx, game);
  if (screen === 'album') return renderAlbum(root, { ...ctx, ...(params || {}) });
  return renderHome(root, { ...ctx, ...(params || {}) });
}

export function showBootScreen(text) {
  if (!root) root = $('#app');
  mount(root, h('div.screen',
    h('div.brand', h('div.eq', h('i'), h('i'), h('i'), h('i'), h('i')), h('h1', 'Musicmyn')),
    h('div.loading-state', h('div.spinner'), h('div', text || t('loading'))),
  ));
}

export function boot() {
  if (!root) root = $('#app');
  document.documentElement.lang = settings().lang;
  player.setVolume(settings().volume);
  screen = 'home';
  render({ resetView: true });
}
