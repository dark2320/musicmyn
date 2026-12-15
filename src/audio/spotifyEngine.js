/**
 * Spotify motoru - Web Playback SDK (Premium gerektirir).
 *
 * Sorun: SDK bir akis oynaticisi. play/pause komutlari aninda degil, ~100-400ms
 * gecikmeyle etki eder. 100 milisaniyelik klip icin bu kabul edilemez.
 *
 * Cozum - "ses kapisi" (volume gating):
 *   1) Parcayi hedef noktanin ~0.9sn ONCESINE, sesi KAPALI olarak konumlandir.
 *   2) resume() cagir ve SDK'nin durum nesnesindeki {position, timestamp}
 *      ciftinden "pozisyon 0 aninin gercek saati" (epoch0) haritasini cikar.
 *   3) Sesi tam olarak epoch0 + startMs aninda ac, epoch0 + startMs + sure
 *      aninda kapat.
 * Ses acma/kapama SDK icinde yerel bir gain islemi oldugu icin aninda gerceklesir.
 * Boylece DUYULABILIR sure milisaniye hassasiyetinde kontrol edilir.
 */

import { getToken } from '../sources/spotifyAuth.js';
import { transferPlayback, playOn, me } from '../sources/spotifyApi.js';

const SDK_SRC = 'https://sdk.scdn.co/spotify-player.js';
const LEAD_MS = 900;          // sessiz "hazirlik" payi
const POLL_MS = 6;

let sdkPromise = null;
function loadSdk() {
  if (sdkPromise) return sdkPromise;
  sdkPromise = new Promise((resolve, reject) => {
    if (window.Spotify && window.Spotify.Player) return resolve(window.Spotify);
    // Callback script'ten ONCE tanimlanmali; SDK yuklenince kendisi cagiriyor.
    window.onSpotifyWebPlaybackSDKReady = () => resolve(window.Spotify);
    const s = document.createElement('script');
    s.src = SDK_SRC;
    s.async = true;
    s.onerror = () => reject(new Error('Spotify SDK yuklenemedi'));
    document.head.appendChild(s);
    setTimeout(() => reject(new Error('Spotify SDK zaman asimi')), 20000);
  });
  return sdkPromise;
}

const median = (a) => {
  const s = a.slice().sort((x, y) => x - y);
  return s[Math.floor(s.length / 2)];
};

export class SpotifyEngine {
  constructor() {
    this.id = 'spotify';
    this.player = null;
    this.deviceId = null;
    this.ready = false;
    this.volume = 0.8;
    this.track = null;
    this.basePos = 0;
    this.timers = [];
    this.lastError = null;
    this.activated = false;
    this.pendingResolve = null;
  }

  /**
   * Bekleyen klip sozunu cozer. Idempotent.
   * stop() bunu cagirmazsa (skip/tahmin sirasinda oluyor) cagiran taraf
   * sonsuza kadar await'te asili kalir ve cal dugmesi kilitlenir.
   */
  _settle() {
    const r = this.pendingResolve;
    this.pendingResolve = null;
    if (r) r();
  }

  get needsAuth() { return true; }

  /** Hesap Premium mi? Degilse SDK hicbir zaman calmaz. */
  static async isPremium() {
    try {
      const profile = await me();
      return { premium: profile && profile.product === 'premium', profile };
    } catch (err) {
      return { premium: false, profile: null, error: err };
    }
  }

  async init() {
    if (this.ready) return true;
    const Spotify = await loadSdk();

    const player = new Spotify.Player({
      name: 'Musicmyn',
      getOAuthToken: (cb) => { getToken().then(cb).catch(() => cb('')); },
      volume: 0,
    });
    this.player = player;

    const readyPromise = new Promise((resolve, reject) => {
      const fail = (type) => ({ message }) => {
        this.lastError = `${type}: ${message}`;
        reject(new Error(this.lastError));
      };
      player.addListener('ready', ({ device_id }) => {
        this.deviceId = device_id;
        this.ready = true;
        resolve(device_id);
      });
      player.addListener('not_ready', () => { this.ready = false; });
      player.addListener('initialization_error', fail('initialization_error'));
      player.addListener('authentication_error', fail('authentication_error'));
      player.addListener('account_error', fail('account_error'));   // Premium degil
      player.addListener('playback_error', ({ message }) => { this.lastError = 'playback_error: ' + message; });
      setTimeout(() => reject(new Error('SDK cihaz zaman asimi')), 15000);
    });

    const connected = await player.connect();
    if (!connected) throw new Error('SDK baglanamadi');
    const deviceId = await readyPromise;
    await transferPlayback(deviceId, false).catch(() => { /* devir basarisiz olsa da play ile cihazi hedefleyecegiz */ });
    return true;
  }

  /** Tarayici otomatik oynatma politikasi icin ilk kullanici dokunusunda cagrilir. */
  async unlock() {
    if (this.activated || !this.player) return;
    this.activated = true;
    if (typeof this.player.activateElement === 'function') {
      try { await this.player.activateElement(); } catch { /* eski surumler bunu bilmiyor */ }
    }
  }

  // Web Playback SDK yalnizca 0..1 kabul ediyor; %100 ustu yukseltme sadece
  // onizleme motorunda mumkun (Spotify sesi EME korumali, Web Audio'ya alinamaz).
  setVolume(v) {
    this.volume = Math.max(0, Math.min(1, v));
  }

  _clearTimers() {
    for (const t of this.timers) clearTimeout(t);
    this.timers = [];
  }

  _at(delayMs, fn) {
    this.timers.push(setTimeout(fn, Math.max(0, delayMs)));
  }

  async _state() {
    try { return await this.player.getCurrentState(); } catch { return null; }
  }

  /** Istenen parca yuklenene kadar bekle. */
  async _waitForTrack(trackId, timeoutMs = 8000) {
    const until = Date.now() + timeoutMs;
    while (Date.now() < until) {
      const s = await this._state();
      const cur = s && s.track_window && s.track_window.current_track;
      if (cur && (cur.id === trackId || (cur.linked_from && cur.linked_from.id === trackId))) return s;
      await new Promise((r) => setTimeout(r, 60));
    }
    return null;
  }

  /**
   * Parcayi cihaza yukle ve hedefin oncesinde SESSIZ + DURAKLATILMIS bekleme
   * pozisyonuna al. Duraklatilmis konumdan resume(), soguk baslatmadan cok
   * daha dusuk gecikmeli oluyor.
   */
  async load(track, startMs = 0) {
    if (!this.ready) await this.init();
    this._clearTimers();
    this.basePos = Math.max(0, startMs >= 500 ? startMs - LEAD_MS : 0);

    await this.player.setVolume(0).catch(() => {});
    try {
      await playOn(this.deviceId, [track.uri], this.basePos);
    } catch (err) {
      return { ok: false, reason: 'PLAY_FAILED: ' + (err.message || err) };
    }
    const s = await this._waitForTrack(track.id);
    if (!s) return { ok: false, reason: 'TRACK_NOT_LOADED' };
    await this.player.pause().catch(() => {});
    await this.player.seek(this.basePos).catch(() => {});

    this.track = track;
    return {
      ok: true,
      timelineMs: s.duration || track.durationMs || 0,
      isPreview: false,
      art: track.art || null,
    };
  }

  /** Baslangic noktasi degistiyse (asama ayni ama mod degistiyse) yeniden konumlan. */
  async reposition(startMs) {
    const base = Math.max(0, startMs >= 500 ? startMs - LEAD_MS : 0);
    if (Math.abs(base - this.basePos) < 30) return;
    this.basePos = base;
    await this.player.pause().catch(() => {});
    await this.player.seek(base).catch(() => {});
  }

  /**
   * Calmanin gercekte basladigi ani yakalar ve "pozisyon 0" anini gercek saate
   * baglar. state.timestamp, o durumun uretildigi gercek zamandir; position ise
   * o andaki calma konumu. Farklari sabit bir referans verir.
   */
  async _lockTimeline(basePos, timeoutMs = 3000) {
    const until = Date.now() + timeoutMs;
    const samples = [];
    while (Date.now() < until) {
      const s = await this._state();
      // Onemli: `position > basePos` BEKLEMIYORUZ. SDK'nin position alani
      // sadece durum degisimlerinde guncelleniyor; resume'dan hemen sonraki
      // durumda position hala basePos'a esittir. Gercek sinyal `paused: false`,
      // zaman referansi ise timestamp - position ciftidir.
      if (s && !s.paused && s.timestamp && s.position >= basePos - 5) {
        samples.push(s.timestamp - s.position);
        if (samples.length >= 2) break;
      }
      await new Promise((r) => setTimeout(r, POLL_MS));
    }
    if (!samples.length) return null;
    return median(samples);
  }

  /**
   * @param {number} startMs  parcanin neresinden
   * @param {number} durMs    kac milisaniye DUYULACAK
   */
  async playClip(startMs, durMs) {
    if (!this.ready) throw new Error('SDK hazir degil');
    await this.unlock();
    this._clearTimers();

    const base = Math.max(0, startMs >= 500 ? startMs - LEAD_MS : 0);
    const vol = this.volume;

    // Sarkinin EN BASI (startMs < 1 sn): hazirlik payi koyacak yer yok, cunku
    // 0'in oncesi yok. Eskiden burada da sesi kapali baslatip kapiyi epoch0'a
    // gore aciyorduk; ama resume -> ilk durum nesnesi gelene kadar parca
    // 100-400ms SESSIZCE calmis oluyordu ve delay negatif cikip kapi gec
    // aciliyordu. 0.1 sn'lik klipte sarkinin basi hic duyulmuyordu ("Sarkinin
    // basindan" modu fiilen calismiyordu). Cozum: duraklatilmis konum zaten
    // hedefte oldugu icin sesi resume'dan ONCE ac - ilk cikan ornek hedefin
    // kendisi olur; kapanisi da epoch0'a gore zamanla.
    const preOpen = base === 0 && startMs === 0;

    await this.player.setVolume(0).catch(() => {});
    const st = await this._state();
    if (!st || Math.abs((st.position || 0) - base) > 60) {
      await this.player.seek(base).catch(() => {});
    }
    if (preOpen) await this.player.setVolume(vol).catch(() => {});
    await this.player.resume();

    return new Promise((resolve) => {
      this.pendingResolve = resolve;
      let finished = false;
      const finish = async () => {
        if (finished) return;
        finished = true;
        this._clearTimers();
        try {
          await this.player.setVolume(0);
          await this.player.pause();
          await this.player.seek(base);
        } catch { /* tur sonunda yeniden yuklenecek */ }
        this._settle();
      };

      const openGate = (afterMs) => {
        this._at(afterMs, async () => {
          try { await this.player.setVolume(vol); } catch { /* yoksay */ }
          this._at(durMs, finish);
        });
      };

      this._lockTimeline(base).then((epoch0) => {
        if (finished) return;
        if (preOpen) {
          // Ses zaten acik; sadece kapanisi gercek zamana bagla.
          if (epoch0 === null) { this._at(durMs, finish); return; }
          const left = (epoch0 + durMs) - Date.now();
          this._at(Math.max(0, Math.min(left, durMs + 600)), finish);
          return;
        }
        // Zaman referansi alinamadiysa (durum gelmedi) hemen ac; duyulan sure
        // yine tam olur, sadece klibin basladigi nokta biraz kayar.
        if (epoch0 === null) { openGate(0); return; }
        const delay = (epoch0 + startMs) - Date.now();
        // startMs'e hazirlik payi kadar once konumlandiysak delay pozitiftir.
        // Sarkinin en basindan calarken delay ~0 veya hafif negatif cikar;
        // o durumda kapiyi hemen aciyoruz.
        openGate(delay > 0 && delay < LEAD_MS + 1500 ? delay : 0);
      });

      // Her ihtimale karsi genel emniyet supabi.
      this._at(LEAD_MS + durMs + 4000, finish);
    });
  }

  async playFull(startMs = 0) {
    await this.unlock();
    this._clearTimers();
    await this.player.seek(Math.max(0, startMs)).catch(() => {});
    await this.player.setVolume(this.volume).catch(() => {});
    await this.player.resume().catch(() => {});
  }

  async stop() {
    this._clearTimers();
    this._settle();
    if (!this.player) return;
    try {
      await this.player.setVolume(0);
      await this.player.pause();
    } catch { /* yoksay */ }
  }

  async dispose() {
    this._clearTimers();
    if (this.player) {
      try { await this.player.pause(); } catch { /* yoksay */ }
      try { this.player.disconnect(); } catch { /* yoksay */ }
    }
    this.player = null;
    this.ready = false;
  }
}
