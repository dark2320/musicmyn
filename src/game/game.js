/**
 * Oyun durum makinesi.
 *
 * Bir "havuz" (pool) = o oturumda cikabilecek tum sarkilar. Havuzdaki her sarki
 * havuz bitene kadar bir kez cikar; ilerleme tarayicida saklanir, boylece ertesi
 * gun kaldigin yerden devam edersin.
 */

import { player } from '../audio/player.js';
import { buildIndex } from '../lib/search.js';
import { fold, cleanTitle, sameTitle, sharesArtist } from '../lib/text.js';
import { hashSeed, rngFrom, shuffle } from '../lib/store.js';
import * as store from '../lib/store.js';
import { settings, audibleMs, WAVE_BARS } from '../config.js';
import * as stats from './stats.js';
import { scoreRound, scoreRun } from './scoring.js';

const MAX_LOAD_ATTEMPTS = 8;

/* ----------------------------- torba ----------------------------- */

function bagKey(poolId) { return `bag:${poolId}`; }
function deadKey(poolId) { return `dead:${poolId}`; }

/** Havuzun kalan sarkilarini yonetir; havuz degisirse (liste duzenlenmis) kendini onarir. */
class Bag {
  constructor(poolId, ids) {
    this.poolId = poolId;
    this.allIds = ids;
    const saved = store.get(bagKey(poolId), null);
    const valid = new Set(ids);
    if (saved && Array.isArray(saved.remaining)) {
      this.remaining = saved.remaining.filter((id) => valid.has(id));
      const known = new Set(saved.remaining.concat(saved.seen || []));
      // Listeye sonradan eklenen sarkilari da torbaya kat.
      const fresh = ids.filter((id) => !known.has(id));
      if (fresh.length) this.remaining = shuffle(this.remaining.concat(fresh));
      this.seen = (saved.seen || []).filter((id) => valid.has(id));
    } else {
      this.remaining = shuffle(ids);
      this.seen = [];
    }
    if (!this.remaining.length && !this.seen.length) this.remaining = shuffle(ids);
  }

  get total() { return this.allIds.length; }
  get done() { return Math.max(0, this.total - this.remaining.length); }
  get empty() { return this.remaining.length === 0; }

  draw() {
    if (!this.remaining.length) return null;
    return this.remaining[0];
  }

  consume(id) {
    this.remaining = this.remaining.filter((x) => x !== id);
    if (!this.seen.includes(id)) this.seen.push(id);
    this.save();
  }

  /** Calinamayan sarki: torbadan cikar ama "cozuldu" saymadan. */
  discard(id) {
    this.remaining = this.remaining.filter((x) => x !== id);
    this.save();
  }

  /** Gecici bir hata (ag/kod cozme): sarkiyi silmek yerine sona at. */
  postpone(id) {
    if (this.remaining.length < 2) return;
    this.remaining = this.remaining.filter((x) => x !== id).concat(id);
    this.save();
  }

  reset() {
    this.remaining = shuffle(this.allIds);
    this.seen = [];
    this.save();
  }

  save() {
    store.set(bagKey(this.poolId), { remaining: this.remaining, seen: this.seen });
  }
}

/* --------------------------- baslangic noktasi --------------------------- */

export function computeStart(timelineMs, isPreview, mode, seedKey, maxClipMs) {
  const timeline = Math.max(1000, timelineMs || 30000);
  const safeEnd = Math.max(0, timeline - maxClipMs - 400);
  if (mode === 'start') return 0;
  if (mode === 'hook') {
    // Onizlemeler zaten sarkinin en tanidik yerinden basliyor; biraz iceri girmek yeter.
    if (isPreview) return Math.min(3500, safeEnd);
    return Math.min(Math.floor(timeline * 0.32), safeEnd);
  }
  // rastgele ama tohumlanmis: ayni sarki her zaman ayni yerden baslar
  const r = rngFrom(hashSeed(String(seedKey)))();
  const lo = isPreview ? 0 : Math.floor(timeline * 0.06);
  const hi = safeEnd;
  return Math.max(0, Math.floor(lo + r * Math.max(0, hi - lo)));
}

/* ------------------------------- oyun ------------------------------- */

export class Game extends EventTarget {
  /**
   * @param {{id:string, name:string, tracks:Array, source:string, art?:string}} pool
   */
  constructor(pool, options = {}) {
    super();
    this.pool = pool;
    this.tracks = pool.tracks.slice();
    this.clipStart = options.clipStart || settings().clipStart;
    this.stages = (options.stages || settings().stages).slice();
    this.dead = new Set(store.get(deadKey(pool.id), []) || []);

    // Calinamadigi bilinen sarkilar hem torbadan hem arama listesinden cikar:
    // "cikma ihtimali olmayan sarki onerilerde gorunmesin".
    this.tracks = this.tracks.filter((t) => !this.dead.has(t.id));

    this.byId = new Map(this.tracks.map((t) => [t.id, t]));
    this.titleCounts = new Map();
    for (const t of this.tracks) {
      const k = fold(cleanTitle(t.title));
      this.titleCounts.set(k, (this.titleCounts.get(k) || 0) + 1);
    }
    this.index = buildIndex(this.tracks);
    this.bag = new Bag(pool.id, this.tracks.map((t) => t.id));

    this.round = null;
    this.busy = false;

    // Bir "run" = pes pese oynanacak N sarki. Bittiginde ozet ekrani gelir.
    // JSON Infinity tasiyamadigi icin ayarda 'all' olarak saklaniyor.
    const rs = options.runSize !== undefined ? options.runSize : settings().runSize;
    this.runSize = (rs === 'all' || rs === Infinity || !Number(rs)) ? Infinity : Number(rs);
    this.startNewRun();
  }

  startNewRun() {
    this.runStartedAt = Date.now();
    this.runTarget = Math.min(this.runSize, this.bag.remaining.length) || 0;
    this.runPlayed = 0;
    this.runSolved = 0;
    this.runListenMs = 0;     // her sarkiyi kacinci saniyede bildiginin toplami
    this.runAudibleMs = 0;    // gercekte kulaga giden toplam ses (tekrarlar dahil)
    this.runLog = [];
    this.runScores = [];
    this.runStreak = stats.read().streak || 0;
  }

  get runScore() {
    return this.runScores.reduce((a, b) => a + b, 0);
  }

  get runComplete() {
    return this.runPlayed >= this.runSize || this.bag.empty;
  }

  get runSummary() {
    return {
      played: this.runPlayed,
      solved: this.runSolved,
      target: this.runTarget,
      elapsedMs: Date.now() - this.runStartedAt,
      listenMs: this.runListenMs,
      audibleMs: Math.round(this.runAudibleMs),
      log: this.runLog.slice(),
      poolExhausted: this.bag.empty,
      ...scoreRun(this.runScores, this.runLog, this.stages),
      poolName: this.pool.name,
      poolId: this.pool.id,
      clipStart: this.clipStart,
      stages: this.stages.slice(),
    };
  }

  get maxClip() { return this.stages[this.stages.length - 1]; }
  get progress() { return { done: this.bag.done, total: this.bag.total }; }
  get finished() { return this.bag.empty; }

  emit(type, detail) { this.dispatchEvent(new CustomEvent(type, { detail })); }

  _markDead(id) {
    this.dead.add(id);
    store.set(deadKey(this.pool.id), Array.from(this.dead).slice(-2000));
    this.bag.discard(id);
    this.tracks = this.tracks.filter((t) => t.id !== id);
    this.byId.delete(id);
    this.index = buildIndex(this.tracks);
  }

  resetPool() {
    this.bag.reset();
    this.startNewRun();
    this.emit('progress', this.progress);
  }

  /** Yeni tur: sarki cek, sesi hazirla, ilk asamayi kur. */
  async nextRound() {
    if (this.busy) return null;
    // Run doldu: yeni sarki cekmek yerine ozet ekranini tetikle.
    if (this.runComplete) {
      this.round = null;
      this.emit(this.bag.empty && this.runPlayed === 0 ? 'exhausted' : 'runComplete', this.runSummary);
      return null;
    }
    this.busy = true;
    this.emit('status', { loading: true });
    try {
      for (let attempt = 0; attempt < MAX_LOAD_ATTEMPTS; attempt++) {
        if (this.bag.empty) {
          // Eski turu temizlemezsek arayuz "havuz bitti" yerine bir onceki
          // sarkinin sonuc ekraninda takili kalir.
          this.round = null;
          this.emit('exhausted', this.progress);
          return null;
        }
        const id = this.bag.draw();
        const track = this.byId.get(id);
        if (!track) { this.bag.discard(id); continue; }

        const provisional = computeStart(
          track.durationMs || 30000, track.source !== 'spotify', this.clipStart, track.id, this.maxClip,
        );
        const res = await player.loadTrack(track, provisional);
        if (!res.ok) {
          this.emit('unplayable', { track, reason: res.reason });
          // Hicbir kaynakta onizleme bulunamadiysa sarki gercekten oynanamaz;
          // diger hatalar (ag, kod cozme, bolge kisiti) gecici olabilir.
          if (res.reason === 'NO_PREVIEW') this._markDead(id);
          else this.bag.postpone(id);
          continue;
        }

        let startMs = computeStart(res.timelineMs, !!res.isPreview, this.clipStart, track.id, this.maxClip);

        // Sessizligi atla: hesaplanan nokta bosluga denk geliyorsa ilk sesin
        // ciktigi ana kay. 0.1 saniyelik klipte 300ms'lik bir intro sessizligi
        // oyunu tamamen oynanamaz kiliyordu.
        const adjusted = player.onsetMs(startMs);
        const safeEnd = Math.max(0, res.timelineMs - this.maxClip - 200);
        startMs = Math.min(Math.max(startMs, adjusted), safeEnd || adjusted);

        // Gercek dalga formu - her sarki icin ayri, yalnizca duyulan kismi
        // aciga cikacak sekilde kullaniliyor (bkz. play.js).
        const peaks = player.peaks(startMs, this.maxClip, WAVE_BARS);

        this.round = {
          track,
          startMs,
          peaks,
          timelineMs: res.timelineMs,
          isPreview: !!res.isPreview,
          engine: res.engine,
          art: res.art || track.art || null,
          stage: 0,
          guesses: [],
          status: 'playing',
          startedAt: Date.now(),
          replays: 0,          // klibi kac kez caldi (puanlamada kucuk bedeli var)
          stagePlayedAt: 0,    // bu asamanin ilk calis ani -> cabukluk bonusu
        };
        this.emit('round', this.round);
        this.emit('progress', this.progress);

        // Sonraki sarkiyi sessizce hazirla ki tur gecisi beklemesiz olsun.
        const nextId = this.bag.remaining[1];
        if (nextId && this.byId.has(nextId)) player.prefetch(this.byId.get(nextId));

        return this.round;
      }
      this.round = null;
      this.emit('error', { reason: 'NO_PLAYABLE' });
      return null;
    } finally {
      this.busy = false;
      this.emit('status', { loading: false });
    }
  }

  get currentDuration() {
    if (!this.round) return this.stages[0];
    return this.stages[Math.min(this.round.stage, this.stages.length - 1)];
  }

  get nextDuration() {
    if (!this.round) return null;
    const i = this.round.stage + 1;
    return i < this.stages.length ? this.stages[i] : null;
  }

  /** Ekranda gosterilen sure ile gercekte calinan sure farkli olabilir. */
  get currentAudible() { return audibleMs(this.currentDuration); }

  async playCurrent() {
    if (!this.round) return;
    const label = this.currentDuration;
    const actual = audibleMs(label);
    this.round.replays += 1;
    if (!this.round.stagePlayedAt) this.round.stagePlayedAt = Date.now();
    this.emit('playing', { on: true, duration: label, actual });
    const t0 = performance.now();
    try {
      await player.playClip(this.round.startMs, actual);
    } catch (err) {
      this.emit('error', { reason: String(err.message || err) });
    } finally {
      // Erken durdurulduysa gercekte calan kadarini say.
      this.runAudibleMs += Math.min(actual, Math.max(0, performance.now() - t0));
      this.emit('playing', { on: false });
    }
  }

  async playFull() {
    if (!this.round) return;
    this.emit('playing', { on: true, full: true });
    await player.playFull(this.round.isPreview ? 0 : 0).catch(() => {});
  }

  async stopAudio() { await player.stop(); }

  /** Tahmin dogru mu? Ayni sarkinin farkli kaydini secmek de dogru sayilir. */
  isCorrect(guessTrack) {
    const target = this.round && this.round.track;
    if (!target || !guessTrack) return false;
    if (guessTrack.id === target.id) return true;
    if (sameTitle(guessTrack.title, target.title)) {
      if (sharesArtist(guessTrack.artists, target.artists)) return true;
      // Havuzda bu baslikta tek sarki varsa sanatci esleşmesi zorunlu degil.
      if ((this.titleCounts.get(fold(cleanTitle(target.title))) || 0) <= 1) return true;
    }
    return false;
  }

  /** @returns {{correct:boolean, over:boolean, stage:number}} */
  submitGuess(guessTrack) {
    if (!this.round || this.round.status !== 'playing') return { correct: false, over: true, stage: 0 };
    const correct = this.isCorrect(guessTrack);
    this.round.guesses.push({ kind: correct ? 'correct' : 'wrong', track: guessTrack });

    if (correct) {
      this.round.status = 'won';
      this.round.solvedAt = this.round.stage + 1;
      this._closeRound(true);
      return { correct: true, over: true, stage: this.round.stage };
    }
    return this._advance();
  }

  skip() {
    if (!this.round || this.round.status !== 'playing') return { correct: false, over: true, stage: 0 };
    this.round.guesses.push({ kind: 'skip', track: null });
    return this._advance();
  }

  _advance() {
    const last = this.round.stage >= this.stages.length - 1;
    if (last) {
      this.round.status = 'lost';
      this._closeRound(false);
      return { correct: false, over: true, stage: this.round.stage };
    }
    this.round.stage += 1;
    this.round.stagePlayedAt = 0;   // cabukluk yeni asamanin ilk calisindan olculur
    this.emit('stage', { stage: this.round.stage, duration: this.currentDuration });
    return { correct: false, over: false, stage: this.round.stage };
  }

  giveUp() {
    if (!this.round || this.round.status !== 'playing') return;
    this.round.status = 'lost';
    this.round.stage = this.stages.length - 1;
    this._closeRound(false);
  }

  /** Tur kapanisi: puan, run sayaclari, torba, istatistikler ve olay - tek yerde. */
  _closeRound(won) {
    const r = this.round;
    // "Dinleme suresi": her sarkiyi kacinci saniyede bildiginin toplami.
    // Bilinemeyen sarkilar icin son asamanin suresi sayilir (o kadar dinlendi).
    const idx = won ? Math.max(0, r.solvedAt - 1) : this.stages.length - 1;
    this.runListenMs += this.stages[Math.min(idx, this.stages.length - 1)];

    const wrongGuesses = r.guesses.filter((g) => g.kind === 'wrong').length;
    const score = scoreRound({
      stageIndex: idx,
      stages: this.stages,
      solved: won,
      replays: r.replays,
      wrongGuesses,
      answerMs: r.stagePlayedAt ? Date.now() - r.stagePlayedAt : 12000,
      popularity: r.track.popularity,
      clipStart: this.clipStart,
      streak: this.runStreak,
    });
    r.score = score;
    this.runScores.push(score.total);
    this.runStreak = won ? this.runStreak + 1 : 0;

    this.runPlayed += 1;
    if (won) this.runSolved += 1;
    this.runLog.push({
      title: r.track.title,
      artist: r.track.artist,
      art: r.art || r.track.art || null,
      won,
      attempt: won ? r.solvedAt : 0,
      score: score.total,
    });
    this.bag.consume(r.track.id);
    stats.record(won, won ? r.solvedAt : 0, score.total);
    this.emit('result', { won, round: r, runComplete: this.runComplete, score });
  }
}
