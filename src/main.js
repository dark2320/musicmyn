/** Giris noktasi. */

import { boot, showBootScreen, render } from './ui/app.js';
import * as auth from './sources/spotifyAuth.js';
import * as sp from './sources/spotifyApi.js';
import { player } from './audio/player.js';
import { toast } from './ui/overlay.js';
import { t } from './i18n.js';
import { REDIRECT_PATH, settings, loadServerConfig } from './config.js';
import * as store from './lib/store.js';

async function refreshProfile() {
  if (!auth.isConnected()) return;
  try {
    const profile = await sp.me();
    store.set('spotify:profile', {
      id: profile.id,
      display_name: profile.display_name,
      product: profile.product,
      country: profile.country,
    });
    // Premium ise SDK'yi arka planda hazirla; oyuna girince beklemeyelim.
    if (profile.product === 'premium' && settings().audioMode !== 'preview') {
      player.ensureSpotify().then((ok) => {
        if (!ok && player.spotifyReason && player.spotifyReason !== 'NO_PREMIUM') {
          console.warn('Spotify SDK hazir degil:', player.spotifyReason);
        }
      });
    } else if (profile.product !== 'premium') {
      player.spotifyState = 'unavailable';
      player.spotifyReason = 'NO_PREMIUM';
    }
  } catch (err) {
    console.warn('profil alinamadi', err);
  }
}

async function start() {
  // Sunucu ortak bir Client ID veriyor mu? Jeton takasi bu degeri kullandigi
  // icin /callback isleminden ONCE ogrenilmeli.
  await loadServerConfig();

  // OAuth donusu
  if (location.pathname === REDIRECT_PATH) {
    showBootScreen('Spotify...');
    const res = await auth.handleCallback();
    history.replaceState(null, '', '/');
    if (!res.ok) {
      toast(t('errAuth') + (res.error ? ' — ' + res.error : ''), 'err', 7000);
    } else {
      await refreshProfile();
      toast('Spotify ✓', 'ok');
    }
    boot();
    return;
  }

  boot();
  refreshProfile();
}

window.addEventListener('musicmyn:lang', () => render());

window.addEventListener('error', (e) => {
  // Sessiz basarisizliklar hata ayiklamayi imkansiz kilar; en azindan konsola dusur.
  console.error('[musicmyn]', e.message, e.filename, e.lineno);
});

start().catch((err) => {
  console.error(err);
  showBootScreen('Hata: ' + (err.message || err));
});
