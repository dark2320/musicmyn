/** Uygulama genelindeki sabitler ve varsayilan ayarlar. */

import * as store from './lib/store.js';

/** Istenen merdiven: 0.1s -> 0.5s -> 1s -> 3s -> 5s -> aciklama. */
export const DEFAULT_STAGES = [100, 500, 1000, 3000, 5000];

export const STAGE_PRESETS = {
  musicmyn: [100, 500, 1000, 3000, 5000],
  kolay: [500, 1000, 2000, 4000, 7000, 12000],
  heardle: [1000, 2000, 4000, 7000, 11000, 16000],
  imkansiz: [50, 100, 250, 500, 1000],
};

export const CLIP_START_MODES = ['start', 'hook', 'random'];

/** Bir run'da kac sarki oynanacak. Infinity = havuz bitene kadar. */
export const RUN_SIZES = [10, 30, Infinity];

export const MAX_VOLUME = 3;      // %300 - yalnizca onizleme motorunda gecerli

/** Dalga formundaki cubuk sayisi (oyun ve arayuz ayni degeri kullanmali). */
export const WAVE_BARS = 76;

/**
 * Ekranda gosterilen sure -> gercekte calinan sure.
 *
 * 0.1 saniye kulakla neredeyse hicbir sey vermiyor, o yuzden etiket "0.1s"
 * kalirken ses 0.2 saniye caliniyor. Kural genel: 100ms ve altindaki
 * asamalar iki katina cikarilir, digerleri aynen kalir.
 */
export function audibleMs(labelMs) {
  return labelMs <= 100 ? labelMs * 2 : labelMs;
}

export const SPOTIFY_SCOPES = [
  'streaming',                 // Web Playback SDK
  'user-read-email',           // SDK zorunlu kiliyor
  'user-read-private',         // SDK zorunlu kiliyor
  'user-modify-playback-state',// cihazda calma baslatmak icin
  'user-read-playback-state',  // cihaz devri / durum
  'user-library-read',         // Begenilen Sarkilar, kayitli albumler
  'playlist-read-private',
  'playlist-read-collaborative',
  'user-top-read',             // En cok dinlenenler
  'user-follow-read',          // takip edilen sanatcilar
].join(' ');

export const REDIRECT_PATH = '/callback';

export const DEFAULTS = {
  lang: 'tr',
  clipStart: 'hook',
  stages: DEFAULT_STAGES.slice(),
  stagePreset: 'musicmyn',
  runSize: 10,
  volume: 0.8,
  audioMode: 'auto',        // auto | spotify | preview | soundcloud
  itunesCountry: 'TR',
  spotifyClientId: '',
  autoplayOnLoad: true,     // yeni tur yuklenince ilk klibi kendi calsin
  privateMode: false,       // Spotify'da ne caldigin gorunmesin (onizleme motoru)
  showPoolProgress: false,  // havuz ilerlemesi varsayilan olarak gizli (goz simgesi)
  artistIncludeFeatures: false,
  soundcloudUrl: '',
  leaderboardOptIn: true,
};

let cached = null;

export function settings() {
  if (!cached) cached = { ...DEFAULTS, ...(store.get('settings', {}) || {}) };
  return cached;
}

export function setSetting(key, value) {
  const s = settings();
  s[key] = value;
  store.set('settings', s);
  window.dispatchEvent(new CustomEvent('musicmyn:settings', { detail: { key, value } }));
  return s;
}

export function resetSettings() {
  cached = { ...DEFAULTS };
  store.set('settings', cached);
  window.dispatchEvent(new CustomEvent('musicmyn:settings', { detail: { key: '*', value: null } }));
}

/** Spotify uygulamasina yazilacak tam redirect adresi. */
export function redirectUri() {
  return `${location.origin}${REDIRECT_PATH}`;
}

/* --------------------------- sunucu varsayilanlari --------------------------- */

/**
 * Sunucu isterse ortak bir Spotify Client ID verebilir (SPOTIFY_CLIENT_ID ortam
 * degiskeni). Bos ise herkes kendi ID'sini Ayarlar'dan girer. Kullanicinin kendi
 * girdigi deger her zaman onceliklidir.
 */
let serverDefaults = { spotifyClientId: '' };

export async function loadServerConfig() {
  try {
    const r = await fetch('/api/config', { cache: 'no-store' });
    if (!r.ok) return serverDefaults;
    const data = await r.json();
    if (data && typeof data.spotifyClientId === 'string') {
      serverDefaults.spotifyClientId = data.spotifyClientId.trim();
    }
  } catch {
    // Uc yoksa (eski sunucu / statik barindirma) sessizce varsayilanla devam.
  }
  return serverDefaults;
}

export function serverClientId() {
  return serverDefaults.spotifyClientId;
}
