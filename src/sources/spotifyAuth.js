/**
 * Spotify OAuth - Authorization Code + PKCE.
 *
 * PKCE sectik cunku client secret gerektirmiyor; boylece uygulama tamamen
 * tarayicida calisabiliyor ve gizli anahtarin sizacagi bir sunucu yok.
 */

import * as store from '../lib/store.js';
import { SPOTIFY_SCOPES, redirectUri, settings, setSetting, serverClientId } from '../config.js';

const AUTH_URL = 'https://accounts.spotify.com/authorize';
const TOKEN_URL = 'https://accounts.spotify.com/api/token';
const TOK_KEY = 'spotify:token';
const VERIFIER_KEY = 'musicmyn:pkce_verifier';   // sessionStorage
const RETURN_KEY = 'musicmyn:pkce_return';

/**
 * Kullanicinin kendi girdigi ID her zaman kazanir; yoksa sunucunun (varsa)
 * verdigi ortak ID'ye duseriz. Ikisi de yoksa Ayarlar'a yonlendiren hata cikar.
 */
export function clientId() {
  return (settings().spotifyClientId || '').trim() || serverClientId();
}

export function setClientId(id) {
  setSetting('spotifyClientId', String(id || '').trim());
}

function randomString(len) {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~';
  const bytes = crypto.getRandomValues(new Uint8Array(len));
  let out = '';
  for (const b of bytes) out += chars[b % chars.length];
  return out;
}

function base64url(buf) {
  let bin = '';
  const bytes = new Uint8Array(buf);
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function challengeFor(verifier) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return base64url(digest);
}

/* ----------------------------- token deposu ----------------------------- */

function saved() {
  return store.get(TOK_KEY, null);
}

function saveToken(data, previousRefresh) {
  const tok = {
    access_token: data.access_token,
    refresh_token: data.refresh_token || previousRefresh || null,
    // 60sn emniyet payi: istek tam sinirda giderse 401 yemeyelim.
    expires_at: Date.now() + (Number(data.expires_in || 3600) - 60) * 1000,
    scope: data.scope || SPOTIFY_SCOPES,
  };
  store.set(TOK_KEY, tok);
  mirrorToDevBridge(tok);
  return tok;
}

/* ------------------------- gelistirme koprusu ------------------------- */

/**
 * Yerelde calisiyorsak oturumu sunucuya aynalar.
 *
 * Neden: Spotify hatalarinin kok nedeni ancak ayni jetonla deney yapilarak
 * bulunabiliyor; tarayici konsolundan tek tek denemek saatler aliyor. Sunucu
 * ucu yalnizca loopback'te acik (bkz. devbridge.js), yayinda 404 doner.
 */
const LOOPBACK = /^(127\.0\.0\.1|localhost|\[?::1\]?)$/.test(location.hostname);
let lastMirrored = '';

export function mirrorToDevBridge(tok) {
  if (!LOOPBACK) return;
  const s = tok || saved();
  if (!s || !s.access_token || s.access_token === lastMirrored) return;
  lastMirrored = s.access_token;
  const profile = store.get('spotify:profile', null);
  fetch('/api/dev/session', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      access_token: s.access_token,
      refresh_token: s.refresh_token,
      client_id: clientId(),
      scope: s.scope,
      expires_at: s.expires_at,
      profile: profile ? { id: profile.id, country: profile.country, product: profile.product } : null,
    }),
  }).catch(() => { /* kopru kapaliysa sessizce gec */ });
}

export function isConnected() {
  const s = saved();
  return !!(s && s.refresh_token);
}

export function logout() {
  store.del(TOK_KEY);
  store.del('spotify:profile');
  window.dispatchEvent(new CustomEvent('musicmyn:spotify-auth', { detail: { connected: false } }));
}

/* ------------------------------ giris akisi ----------------------------- */

export async function login(returnTo) {
  const id = clientId();
  if (!id) throw new Error('NO_CLIENT_ID');
  const verifier = randomString(96);
  sessionStorage.setItem(VERIFIER_KEY, verifier);
  sessionStorage.setItem(RETURN_KEY, returnTo || 'home');
  const params = new URLSearchParams({
    client_id: id,
    response_type: 'code',
    redirect_uri: redirectUri(),
    code_challenge_method: 'S256',
    code_challenge: await challengeFor(verifier),
    scope: SPOTIFY_SCOPES,
    state: randomString(16),
    show_dialog: 'false',
  });
  location.href = `${AUTH_URL}?${params}`;
}

/**
 * /callback sayfasinda cagrilir. Basarilirsa token saklanir.
 * @returns {Promise<{ok:boolean, returnTo:string, error?:string}>}
 */
export async function handleCallback() {
  const url = new URL(location.href);
  const code = url.searchParams.get('code');
  const err = url.searchParams.get('error');
  const returnTo = sessionStorage.getItem(RETURN_KEY) || 'home';
  sessionStorage.removeItem(RETURN_KEY);

  if (err) return { ok: false, returnTo, error: err };
  if (!code) return { ok: false, returnTo, error: 'no_code' };

  const verifier = sessionStorage.getItem(VERIFIER_KEY);
  sessionStorage.removeItem(VERIFIER_KEY);
  if (!verifier) return { ok: false, returnTo, error: 'no_verifier' };

  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    redirect_uri: redirectUri(),
    client_id: clientId(),
    code_verifier: verifier,
  });

  try {
    const r = await fetch(TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
    });
    const data = await r.json();
    if (!r.ok || !data.access_token) {
      return { ok: false, returnTo, error: data.error_description || data.error || 'token_failed' };
    }
    saveToken(data);
    window.dispatchEvent(new CustomEvent('musicmyn:spotify-auth', { detail: { connected: true } }));
    return { ok: true, returnTo };
  } catch (e) {
    return { ok: false, returnTo, error: String(e.message || e) };
  }
}

/* ------------------------------- yenileme ------------------------------- */

let refreshing = null;

async function refresh() {
  const s = saved();
  if (!s || !s.refresh_token) throw new Error('NOT_CONNECTED');
  // Es zamanli birden fazla istek 401 alirsa tek bir yenileme yapilsin.
  if (refreshing) return refreshing;
  refreshing = (async () => {
    const body = new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: s.refresh_token,
      client_id: clientId(),
    });
    const r = await fetch(TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok || !data.access_token) {
      // refresh_token gecersizse temiz baslangic tek cikis yolu.
      logout();
      throw new Error('REFRESH_FAILED');
    }
    return saveToken(data, s.refresh_token);
  })().finally(() => { refreshing = null; });
  return refreshing;
}

/** Gecerli bir erisim jetonu dondurur; gerekiyorsa yeniler. */
export async function getToken() {
  let s = saved();
  if (!s) throw new Error('NOT_CONNECTED');
  if (Date.now() >= (s.expires_at || 0)) s = await refresh();
  mirrorToDevBridge(s);
  return s.access_token;
}

/** Web Playback SDK'nin bekledigi imza. */
export function oauthCallback(cb) {
  getToken().then(cb).catch(() => cb(''));
}

export async function forceRefresh() {
  return refresh();
}
