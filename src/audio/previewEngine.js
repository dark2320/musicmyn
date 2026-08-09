/**
 * Onizleme motoru - Web Audio API.
 *
 * 30sn'lik onizlemeyi tamamen indirip AudioBuffer'a cozuyoruz. Bunun avantaji:
 * AudioBufferSourceNode.start(when, offset, duration) ORNEK HASSASIYETINDE
 * calisir. Yani 0.1 saniye tam olarak 0.1 saniyedir - <audio> elementiyle
 * setTimeout kullansaydik 20-50ms sapma olurdu ki 100ms'lik klipte bu %50 hata.
 *
 * Sesi kendi sunucumuzdaki /api/audio uzerinden cekiyoruz; boylece CORS
 * kisitlamasi olmadan arrayBuffer alabiliyoruz.
 */

import { resolvePreview } from '../sources/resolver.js';

const MAX_BUFFERS = 40;

export class PreviewEngine {
  constructor() {
    this.id = 'preview';
    this.ctx = null;
    this.master = null;
    this.comp = null;
    this.buffers = new Map();     // url -> AudioBuffer (LRU)
    this.node = null;             // calan kaynak
    this.volume = 0.8;
    this.track = null;
    this.buffer = null;
    this.stopTimer = null;
    this.pendingResolve = null;   // suren klibin sozu
  }

  get ready() { return true; }
  get needsAuth() { return false; }

  async init() {
    if (this.ctx) return;
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) throw new Error('Web Audio desteklenmiyor');
    this.ctx = new Ctx();
    this.master = this.ctx.createGain();
    this.master.gain.value = 1;
    // Ses %100'un uzerine cikabildigi icin (300%'e kadar) cikisa yumusak bir
    // limitleyici koyuyoruz; aksi halde yukseltilen sinyal sert sekilde kirpilir.
    this.comp = this.ctx.createDynamicsCompressor();
    this.comp.threshold.value = -3;
    this.comp.knee.value = 12;
    this.comp.ratio.value = 6;
    this.comp.attack.value = 0.002;
    this.comp.release.value = 0.18;
    this.master.connect(this.comp);
    this.comp.connect(this.ctx.destination);
  }

  /** Baglam hazir mi - await etmeden bilmek icin. */
  get running() { return !!this.ctx && this.ctx.state === 'running'; }

  /** Tarayici otomatik oynatma politikasi: ilk kullanici dokunusunda cagrilmali. */
  async unlock() {
    await this.init();
    if (this.ctx.state === 'suspended') {
      try { await this.ctx.resume(); } catch { /* kullanici tekrar dokununca cozulur */ }
    }
  }

  setVolume(v) { this.volume = Math.max(0, Math.min(3, v)); }

  /**
   * Bekleyen klip sozunu cozer. Idempotent.
   *
   * Bu KRITIK: stop() cagrildiginda sozu cozmezsek (skip/tahmin sirasinda oluyor)
   * cagiran taraf sonsuza kadar await'te asili kalir, "caliyor" bayragi true
   * takilir ve cal dugmesi bir daha calismaz.
   */
  _settle() {
    const r = this.pendingResolve;
    this.pendingResolve = null;
    if (r) r();
  }

  async _decode(url) {
    const hit = this.buffers.get(url);
    if (hit) {
      this.buffers.delete(url); this.buffers.set(url, hit);   // LRU tazele
      return hit;
    }
    const res = await fetch('/api/audio?u=' + encodeURIComponent(url));
    if (!res.ok) throw new Error('onizleme indirilemedi (' + res.status + ')');
    const bytes = await res.arrayBuffer();
    const buf = await this.ctx.decodeAudioData(bytes);
    this.buffers.set(url, buf);
    if (this.buffers.size > MAX_BUFFERS) {
      this.buffers.delete(this.buffers.keys().next().value);
    }
    return buf;
  }

  /**
   * @returns {Promise<{ok:boolean, timelineMs:number, isPreview:boolean, art?:string, reason?:string}>}
   */
  async load(track) {
    await this.init();
    this.stop();
    let url = track.previewUrl || null;
    let art = track.art || null;
    if (!url) {
      const res = await resolvePreview(track);
      if (!res) return { ok: false, reason: 'NO_PREVIEW' };
      url = res.previewUrl;
      art = art || res.art;
    }
    try {
      this.buffer = await this._decode(url);
    } catch (err) {
      return { ok: false, reason: String(err.message || err) };
    }
    this.track = track;
    return {
      ok: true,
      timelineMs: Math.floor(this.buffer.duration * 1000),
      isPreview: true,
      art,
      previewUrl: url,
    };
  }

  /** Bir sonraki turu gorunmez sekilde hazirla (bekleme hissini yok eder). */
  async prefetch(track) {
    try {
      await this.init();
      let url = track.previewUrl;
      if (!url) {
        const res = await resolvePreview(track);
        if (!res) return false;
        url = res.previewUrl;
      }
      await this._decode(url);
      return true;
    } catch {
      return false;
    }
  }

  /* ------------------------- ses analizi ------------------------- */

  /**
   * Sesin GERCEKTEN basladigi ani bulur.
   *
   * Neden gerekli: bircok sarkida basta 200-800ms sessizlik ya da cok sessiz
   * bir fade-in var. 0.1 saniyelik klip bu bosluga denk gelirse oyuncu
   * hicbir sey duymuyor. Burada sessizligi atlayip ilk sesin cikitigi ana
   * kayiyoruz - "blank space'de zaman oynamasin".
   *
   * Yontem: sinyali kisa bloklara bolup her blogun TEPE degerine bakiyoruz.
   * Ornek ornek bakmak ise yaramaz cunku dalga formu her periyotta sifiri
   * kesiyor; tepe zarfi ise sessizligi guvenilir sekilde ayirt ediyor.
   *
   * Hassasiyet: esik, parcanin kendi tepe degerinin binde 3'u (~-50 dB) ya da
   * mutlak -60 dBFS'ten hangisi buyukse. Bu, en hafif intro sesini bile
   * yakalar ama dijital sessizlikte tetiklenmez. Bulunan andan 8ms geri
   * gidiyoruz ki atak transiyenti kesilmesin.
   */
  onsetMs(fromMs = 0, searchMs = 8000) {
    const buf = this.buffer;
    if (!buf) return fromMs;

    const sr = buf.sampleRate;
    const ch = buf.getChannelData(0);
    const ch2 = buf.numberOfChannels > 1 ? buf.getChannelData(1) : null;

    // Parcanin genel tepe degeri (hizli olsun diye seyrek ornekleme).
    if (this._peakCache === undefined || this._peakCacheBuf !== buf) {
      let peak = 0;
      for (let i = 0; i < ch.length; i += 11) {
        const a = Math.abs(ch[i]);
        if (a > peak) peak = a;
      }
      this._peakCache = peak;
      this._peakCacheBuf = buf;
    }
    // Esik iki kaynagin buyugu:
    //   - goreli: tepe degerin ~58 dB altina kadar in. Govdesi yuksek sesli
    //     ama intro'su cok kisik parcalarda intro kacmasin diye dusuk tutuldu.
    //   - mutlak: -68 dBFS. Dijital sessizligi ve dither gurultusunu (tipik
    //     -80 dBFS) elemek icin taban.
    const peak = this._peakCache || 1;
    const threshold = Math.max(peak * 0.0012, 0.0004);

    const block = Math.max(8, Math.round(sr * 0.0005));   // 0.5ms - cok ince
    const start = Math.max(0, Math.floor((fromMs / 1000) * sr));
    const end = Math.min(ch.length, start + Math.floor((searchMs / 1000) * sr));

    let hot = 0;
    for (let i = start; i + block <= end; i += block) {
      let blockPeak = 0;
      for (let j = i; j < i + block; j++) {
        const a = ch2 ? Math.max(Math.abs(ch[j]), Math.abs(ch2[j])) : Math.abs(ch[j]);
        if (a > blockPeak) blockPeak = a;
      }
      if (blockPeak >= threshold) {
        hot++;
        // Iki ardisik sicak blok: tek orneklik tik/dither yanlis tetiklemesin.
        if (hot >= 2) {
          const onsetSample = i - block;          // ilk sicak blogun basi
          const backoff = Math.round(sr * 0.008); // 8ms geri: atak kesilmesin
          return Math.max(fromMs, ((onsetSample - backoff) / sr) * 1000);
        }
      } else {
        hot = 0;
      }
    }
    return fromMs;   // hic ses bulunamadi: oldugu gibi birak
  }

  /**
   * Dalga formu icin tepe zarfi. Her sarkinin GERCEK sesini cizebilmek icin.
   * @returns {number[]|null} 0..1 arasi `bars` adet deger
   */
  peaks(startMs, durMs, bars) {
    const buf = this.buffer;
    if (!buf || !bars) return null;
    const sr = buf.sampleRate;
    const ch = buf.getChannelData(0);
    const from = Math.max(0, Math.floor((startMs / 1000) * sr));
    const to = Math.min(ch.length, from + Math.floor((durMs / 1000) * sr));
    if (to <= from) return null;

    const per = Math.max(1, Math.floor((to - from) / bars));
    const out = new Array(bars);
    let maxV = 0;
    for (let b = 0; b < bars; b++) {
      const s = from + b * per;
      const e = Math.min(to, s + per);
      let p = 0;
      for (let i = s; i < e; i++) { const a = Math.abs(ch[i]); if (a > p) p = a; }
      out[b] = p;
      if (p > maxV) maxV = p;
    }
    // Normalize + hafif egri: sessiz bolumler tamamen kaybolmasin.
    const norm = maxV || 1;
    for (let b = 0; b < bars; b++) {
      out[b] = Math.max(0.06, Math.pow(out[b] / norm, 0.62));
    }
    return out;
  }

  stop() {
    if (this.stopTimer) { clearTimeout(this.stopTimer); this.stopTimer = null; }
    if (this.node) {
      try { this.node.src.onended = null; this.node.src.stop(); } catch { /* zaten durmus */ }
      try { this.node.src.disconnect(); this.node.gain.disconnect(); } catch { /* yoksay */ }
      this.node = null;
    }
    this._settle();
  }

  _schedule(startMs, durMs, fadeOverride) {
    const ctx = this.ctx;
    const buf = this.buffer;
    if (!buf) throw new Error('yuklu tampon yok');

    const total = buf.duration;
    const offset = Math.max(0, Math.min(total - 0.02, startMs / 1000));
    const wanted = durMs === Infinity ? total - offset : durMs / 1000;
    const dur = Math.max(0.02, Math.min(wanted, total - offset));

    // Klik sesini onlemek icin kucuk bir zarf. 4ms yeterli: daha uzun bir fade
    // hem gecikme hissi yaratiyor hem de 100ms'lik klipte sesin %20'sini yiyor.
    const fade = fadeOverride !== undefined ? fadeOverride : Math.min(0.004, dur / 6);

    const src = ctx.createBufferSource();
    src.buffer = buf;
    const gain = ctx.createGain();
    src.connect(gain);
    gain.connect(this.master);

    // Planlama payi: 30ms belirgin bir "gecikme" hissi veriyordu. 4ms, tipik
    // 128 orneklik render blogunun (~2.7ms @48kHz) hemen ustunde - hem guvenli
    // hem de dokunusla ses arasindaki bosluk algilanamayacak kadar kisa.
    const t0 = ctx.currentTime + 0.004;
    const v = this.volume;
    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.linearRampToValueAtTime(v, t0 + fade);
    gain.gain.setValueAtTime(v, t0 + Math.max(fade, dur - fade));
    gain.gain.linearRampToValueAtTime(0.0001, t0 + dur);

    src.start(t0, offset, dur + 0.03);
    src.stop(t0 + dur + 0.02);

    this.node = { src, gain };
    return { src, endsInMs: (t0 - ctx.currentTime + dur) * 1000 };
  }

  /** @returns {Promise<void>} klip bitince (ya da durdurulunca) cozulur */
  async playClip(startMs, durMs) {
    // Baglam zaten calisiyorsa hicbir sey await etme. Onceden burada kosulsuz
    // bir `await unlock()` vardi ve her basista fazladan bir tur gecikme katiyordu.
    if (!this.running) await this.unlock();
    this.stop();
    const { src, endsInMs } = this._schedule(startMs, durMs);
    return new Promise((resolve) => {
      this.pendingResolve = resolve;
      src.onended = () => this._settle();
      this.stopTimer = setTimeout(() => this._settle(), endsInMs + 120);
    });
  }

  async playFull(startMs = 0) {
    await this.unlock();
    this.stop();
    const { src, endsInMs } = this._schedule(startMs, Infinity, 0.02);
    return new Promise((resolve) => {
      this.pendingResolve = resolve;
      src.onended = () => this._settle();
      this.stopTimer = setTimeout(() => this._settle(), endsInMs + 200);
    });
  }

  async dispose() {
    this.stop();
    this.buffers.clear();
    if (this.ctx) { try { await this.ctx.close(); } catch { /* yoksay */ } this.ctx = null; }
  }
}
