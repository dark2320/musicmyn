/**
 * SoundCloud motoru - resmi Widget API.
 *
 * SoundCloud yeni uygulama kaydini yillar once kapatti, yani API anahtari
 * alinamiyor. Ama Widget API anahtar istemez: herkese acik bir set/calma
 * listesi baglantisini gizli bir iframe'e yukleyip icindeki parcalari
 * listeleyebiliyor ve konumlandirip calabiliyoruz.
 *
 * Klip hassasiyeti Spotify'daki ile ayni mantikta: sessiz basla, konumu
 * ornekleyip gercek saate bagla, kapiyi tam zamaninda ac/kapa.
 */

import { splitArtistTitle, cleanTitle } from '../lib/text.js';

const API_SRC = 'https://w.soundcloud.com/player/api.js';
const LEAD_MS = 900;

let apiPromise = null;
function loadApi() {
  if (apiPromise) return apiPromise;
  apiPromise = new Promise((resolve, reject) => {
    if (window.SC && window.SC.Widget) return resolve(window.SC);
    const s = document.createElement('script');
    s.src = API_SRC;
    s.async = true;
    s.onload = () => (window.SC ? resolve(window.SC) : reject(new Error('SC API yuklenemedi')));
    s.onerror = () => reject(new Error('SC API yuklenemedi'));
    document.head.appendChild(s);
    setTimeout(() => reject(new Error('SC API zaman asimi')), 20000);
  });
  return apiPromise;
}

export function isSoundCloudUrl(u) {
  return /^https?:\/\/(www\.|m\.)?soundcloud\.com\/[^\s]+/i.test(String(u || '').trim());
}

export class SoundCloudEngine {
  constructor() {
    this.id = 'soundcloud';
    this.widget = null;
    this.iframe = null;
    this.sounds = [];
    this.volume = 0.8;
    this.timers = [];
    this.loadedUrl = null;
    this.currentIndex = -1;
    this.pendingResolve = null;
  }

  /** Bekleyen klip sozunu cozer (bkz. previewEngine._settle - ayni kilitlenme). */
  _settle() {
    const r = this.pendingResolve;
    this.pendingResolve = null;
    if (r) r();
  }

  get needsAuth() { return false; }
  get ready() { return !!this.widget; }

  async _ensureWidget() {
    if (this.widget) return this.widget;
    const SC = await loadApi();
    const frame = document.createElement('iframe');
    frame.id = 'musicmyn-sc';
    frame.allow = 'autoplay';
    frame.width = '100%';
    frame.height = '166';
    frame.style.cssText = 'position:absolute;left:-99999px;top:0;width:1px;height:1px;border:0;';
    frame.src = 'https://w.soundcloud.com/player/?url=' +
      encodeURIComponent('https://soundcloud.com/discover') +
      '&auto_play=false&visual=false&show_artwork=false';
    document.body.appendChild(frame);
    this.iframe = frame;
    this.widget = SC.Widget(frame);
    await new Promise((resolve) => {
      let done = false;
      this.widget.bind(SC.Widget.Events.READY, () => { if (!done) { done = true; resolve(); } });
      setTimeout(() => { if (!done) { done = true; resolve(); } }, 8000);
    });
    return this.widget;
  }

  /** Bir set/calma listesi baglantisindan sarki listesi cikarir. */
  async loadPlaylist(url) {
    const w = await this._ensureWidget();
    const SC = window.SC;
    await new Promise((resolve, reject) => {
      let settled = false;
      w.load(url, {
        auto_play: false,
        show_artwork: false,
        callback: () => { if (!settled) { settled = true; resolve(); } },
      });
      setTimeout(() => { if (!settled) { settled = true; reject(new Error('SC yukleme zaman asimi')); } }, 15000);
    });
    this.loadedUrl = url;

    const sounds = await new Promise((resolve) => {
      let settled = false;
      w.getSounds((list) => { if (!settled) { settled = true; resolve(list || []); } });
      setTimeout(() => { if (!settled) { settled = true; resolve([]); } }, 10000);
    });

    this.sounds = sounds;
    const tracks = [];
    for (let i = 0; i < sounds.length; i++) {
      const s = sounds[i];
      if (!s || !s.title) continue;             // tembel yuklenen bos yuvalar
      const parsed = splitArtistTitle(s.title);
      const artist = parsed.artist || (s.user && s.user.username) || 'SoundCloud';
      const title = parsed.title || s.title;
      tracks.push({
        id: 'sc:' + (s.id || i),
        scIndex: i,
        title,
        artists: [artist],
        artist,
        album: '',
        art: (s.artwork_url || (s.user && s.user.avatar_url) || '').replace('-large', '-t300x300') || null,
        durationMs: s.duration || 0,
        popularity: 50,
        uri: s.permalink_url || null,
        spotifyUrl: s.permalink_url || null,
        cleanTitle: cleanTitle(title),
        source: 'soundcloud',
      });
    }
    return tracks;
  }

  setVolume(v) { this.volume = Math.max(0, Math.min(1, v)); }

  _clearTimers() { for (const t of this.timers) clearTimeout(t); this.timers = []; }
  _at(ms, fn) { this.timers.push(setTimeout(fn, Math.max(0, ms))); }

  _position() {
    return new Promise((resolve) => {
      let done = false;
      this.widget.getPosition((p) => { if (!done) { done = true; resolve(p); } });
      setTimeout(() => { if (!done) { done = true; resolve(-1); } }, 400);
    });
  }

  async load(track, startMs = 0) {
    if (!this.widget) return { ok: false, reason: 'SC_NOT_READY' };
    this._clearTimers();
    this.widget.setVolume(0);
    if (track.scIndex !== this.currentIndex) {
      this.widget.skip(track.scIndex);
      this.currentIndex = track.scIndex;
      await new Promise((r) => setTimeout(r, 500));
    }
    this.widget.pause();
    const base = Math.max(0, startMs >= 500 ? startMs - LEAD_MS : 0);
    this.widget.seekTo(base);
    return {
      ok: true,
      timelineMs: track.durationMs || 0,
      isPreview: false,
      art: track.art || null,
    };
  }

  async playClip(startMs, durMs) {
    if (!this.widget) throw new Error('SC hazir degil');
    this._clearTimers();
    const base = Math.max(0, startMs >= 500 ? startMs - LEAD_MS : 0);
    const vol = Math.round(this.volume * 100);

    this.widget.setVolume(0);
    this.widget.seekTo(base);
    this.widget.play();

    return new Promise((resolve) => {
      this.pendingResolve = resolve;
      let finished = false;
      const finish = () => {
        if (finished) return;
        finished = true;
        this._clearTimers();
        this.widget.setVolume(0);
        this.widget.pause();
        this.widget.seekTo(base);
        this._settle();
      };
      const openGate = (afterMs) => {
        this._at(afterMs, () => {
          this.widget.setVolume(vol);
          this._at(durMs, finish);
        });
      };

      const t0 = Date.now();
      const poll = async () => {
        if (finished) return;
        const p = await this._position();
        if (p >= startMs) { openGate(0); return; }
        if (p > base) {
          // Konum ilerlemeye basladi: yerel saate baglayip tam zamanini hesapla.
          const epoch0 = Date.now() - p;
          const delay = (epoch0 + startMs) - Date.now();
          if (delay <= 12) { openGate(0); return; }
          if (delay < LEAD_MS + 1200) { openGate(delay); return; }
        }
        if (Date.now() - t0 > 4000) { openGate(0); return; }
        this._at(8, poll);
      };
      poll();

      this._at(LEAD_MS + durMs + 5000, finish);
    });
  }

  async playFull(startMs = 0) {
    this._clearTimers();
    this.widget.seekTo(Math.max(0, startMs));
    this.widget.setVolume(Math.round(this.volume * 100));
    this.widget.play();
  }

  async stop() {
    this._clearTimers();
    this._settle();
    if (this.widget) { this.widget.setVolume(0); this.widget.pause(); }
  }

  async dispose() {
    await this.stop();
    if (this.iframe && this.iframe.parentNode) this.iframe.parentNode.removeChild(this.iframe);
    this.widget = null;
    this.iframe = null;
  }
}
