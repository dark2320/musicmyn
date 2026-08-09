/**
 * Ses motorlarinin onunde duran tek arayuz.
 *
 * Oyun mantigi hangi motorun calistigini bilmek zorunda kalmasin diye burada
 * secim, yedege dusme ve ses seviyesi tek yerde toplandi.
 */

import { PreviewEngine } from './previewEngine.js';
import { SpotifyEngine } from './spotifyEngine.js';
import { SoundCloudEngine } from './soundcloudEngine.js';
import { settings } from '../config.js';
import * as auth from '../sources/spotifyAuth.js';

class Player {
  constructor() {
    this.preview = new PreviewEngine();
    this.spotify = null;
    this.soundcloud = null;
    this.active = null;
    this.spotifyState = 'unknown';    // unknown | ok | unavailable
    this.spotifyReason = '';
    this.lastLoad = null;
  }

  get engineId() { return this.active ? this.active.id : null; }
  get isPreview() { return this.engineId === 'preview'; }

  setVolume(v) {
    this.preview.setVolume(v);
    if (this.spotify) this.spotify.setVolume(v);
    if (this.soundcloud) this.soundcloud.setVolume(v);
  }

  async unlock() {
    if (!this.preview.running) await this.preview.unlock().catch(() => {});
    if (this.spotify && !this.spotify.activated) await this.spotify.unlock().catch(() => {});
  }

  /** SoundCloud motoru (calma listesi listelemek icin de kullaniliyor). */
  async getSoundCloud() {
    if (!this.soundcloud) {
      this.soundcloud = new SoundCloudEngine();
      this.soundcloud.setVolume(settings().volume);
    }
    return this.soundcloud;
  }

  /**
   * Spotify motorunu hazirlamayi dener. Premium yoksa ya da SDK bir sebeple
   * calismazsa sessizce 'unavailable' isaretlenir ve onizlemeye duseriz.
   */
  async ensureSpotify() {
    const mode = settings().audioMode;
    if (mode === 'preview' || mode === 'soundcloud') return false;
    // Gizli mod: Web Playback SDK bir Spotify Connect cihazi olusturur ve
    // caldigi parca kullanicinin diger cihazlarinda gorunur. Bunu tamamen
    // engellemenin tek yolu cihazi hic yaratmamak - sarki listeleri yine
    // Spotify'dan gelir, ses onizleme motorundan calar.
    if (settings().privateMode) {
      this.spotifyState = 'unavailable';
      this.spotifyReason = 'PRIVATE_MODE';
      return false;
    }
    if (this.spotifyState === 'ok') return true;
    if (this.spotifyState === 'unavailable') return false;
    if (!auth.isConnected()) { this.spotifyState = 'unavailable'; this.spotifyReason = 'NOT_CONNECTED'; return false; }

    try {
      const { premium } = await SpotifyEngine.isPremium();
      if (!premium) {
        this.spotifyState = 'unavailable';
        this.spotifyReason = 'NO_PREMIUM';
        return false;
      }
      const eng = new SpotifyEngine();
      eng.setVolume(settings().volume);
      await eng.init();
      this.spotify = eng;
      this.spotifyState = 'ok';
      return true;
    } catch (err) {
      this.spotifyState = 'unavailable';
      this.spotifyReason = String((err && err.message) || err);
      return false;
    }
  }

  /**
   * @returns {Promise<{ok:boolean, engine:string, timelineMs:number, isPreview:boolean, art?:string, fellBack?:boolean, reason?:string}>}
   */
  async loadTrack(track, startMs = 0) {
    await this.stop();
    const mode = settings().audioMode;

    if (track.source === 'soundcloud' || mode === 'soundcloud') {
      const sc = await this.getSoundCloud();
      const res = await sc.load(track, startMs);
      if (res.ok) { this.active = sc; this.lastLoad = res; return { ...res, engine: 'soundcloud' }; }
      return { ok: false, engine: 'soundcloud', reason: res.reason };
    }

    const spotifyable = !!(track.uri && track.source === 'spotify');
    let fellBack = false;
    if (spotifyable && mode !== 'preview') {
      if (await this.ensureSpotify()) {
        const res = await this.spotify.load(track, startMs);
        if (res.ok) { this.active = this.spotify; this.lastLoad = res; return { ...res, engine: 'spotify' }; }
        fellBack = true;
        this.spotifyReason = res.reason || 'LOAD_FAILED';
      }
    }
    // "Sadece Spotify" seciliyse sozunde duralim: parca Spotify'da calmiyorsa
    // onizlemeye kacmak yerine turu atla. (Spotify URI'si olmayan hazir paket
    // sarkilari istisna - orada onizleme tek secenek.)
    if (mode === 'spotify' && spotifyable) {
      return { ok: false, engine: 'spotify', reason: this.spotifyReason || 'SPOTIFY_UNAVAILABLE' };
    }

    const res = await this.preview.load(track);
    if (res.ok) { this.active = this.preview; this.lastLoad = res; return { ...res, engine: 'preview', fellBack }; }
    return { ok: false, engine: 'preview', reason: res.reason, fellBack };
  }

  /** Sonraki turu arka planda hazirla. Sadece onizleme motorunda anlamli. */
  async prefetch(track) {
    if (!track) return;
    if (this.engineId === 'preview' || this.spotifyState !== 'ok') {
      await this.preview.prefetch(track).catch(() => {});
    }
  }

  /**
   * Sessizligi atlayip ilk sesin ciktigi ana kayar.
   * Yalnizca onizleme motorunda mumkun - Spotify SDK'da ham ornege erisemiyoruz.
   */
  onsetMs(fromMs) {
    if (this.active === this.preview) return this.preview.onsetMs(fromMs);
    return fromMs;
  }

  /** Dalga formu icin gercek tepe zarfi (onizleme motorunda). */
  peaks(startMs, durMs, bars) {
    if (this.active === this.preview) return this.preview.peaks(startMs, durMs, bars);
    return null;
  }

  async playClip(startMs, durMs) {
    if (!this.active) throw new Error('yuklu parca yok');
    // unlock yalnizca gerekiyorsa await ediliyor; her basista bir tur beklemek
    // dokunus-ses gecikmesini gozle gorulur sekilde artiriyordu.
    const p = this.unlock();
    if (!this.preview.running) await p;
    return this.active.playClip(startMs, durMs);
  }

  async playFull(startMs = 0) {
    if (!this.active) return;
    await this.unlock();
    return this.active.playFull(startMs);
  }

  async stop() {
    if (this.active && this.active.stop) { try { await this.active.stop(); } catch { /* yoksay */ } }
    this.preview.stop();
  }

  async releaseSpotify() {
    if (this.spotify) { await this.spotify.dispose().catch(() => {}); this.spotify = null; }
    this.spotifyState = 'unknown';
  }
}

export const player = new Player();
