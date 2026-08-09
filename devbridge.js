/**
 * Gelistirme koprusu - YALNIZCA loopback'te (127.0.0.1 / ::1) acilir.
 *
 * Neden var: Spotify hatalarinin (ozellikle 403'lerin) kok nedenini tarayici
 * konsoluna bakarak bulmak cok yavas. Bu kopru, tarayicidaki oturumu sunucuya
 * aynalar; boylece ayni jetonla Node tarafindan istedigin kadar deney
 * yapabilirsin (curl / test betikleri) ve hatanin TAM govdesini gorursun.
 *
 * Guvenlik:
 *  - Sunucu 0.0.0.0'a baglanmissa (yayin modu) kopru hic acilmaz.
 *  - Yalnizca loopback adresinden gelen istekler kabul edilir.
 *  - Tarayicidan gelen capraz-site istekleri Origin kontrolu ile reddedilir,
 *    yani baska bir sekme bu ucu kullanip jetonu calamaz.
 *  - Jeton diske `.data/devsession.json` icine yazilir; `.data/` zaten yerel.
 */

import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

const TOKEN_URL = 'https://accounts.spotify.com/api/token';

export function createDevBridge({ dataDir, host, port }) {
  const FILE = join(dataDir, 'devsession.json');
  const SELF = new Set([
    `http://127.0.0.1:${port}`,
    `http://localhost:${port}`,
  ]);
  // Yayin modunda (0.0.0.0 gibi) kopru tamamen kapali.
  // Yerelde de istemiyorsan: MUSICMYN_NO_DEV_BRIDGE=1 node server.js
  const enabled = !process.env.MUSICMYN_NO_DEV_BRIDGE
    && (host === '127.0.0.1' || host === 'localhost' || host === '::1');

  /** @type {any} */
  let session = null;
  let loaded = false;

  async function load() {
    if (loaded) return session;
    loaded = true;
    if (!existsSync(FILE)) return null;
    try { session = JSON.parse(await readFile(FILE, 'utf8')); } catch { session = null; }
    return session;
  }

  async function save(next) {
    session = next;
    await mkdir(dataDir, { recursive: true });
    await writeFile(FILE, JSON.stringify(next, null, 2), 'utf8');
  }

  function isLoopback(req) {
    const a = req.socket.remoteAddress || '';
    return a === '127.0.0.1' || a === '::1' || a === '::ffff:127.0.0.1';
  }

  /** Tarayicidan gelen capraz-site cagrilarini engelle. Node/curl Origin gondermez. */
  function originOk(req) {
    const o = req.headers.origin;
    return !o || SELF.has(o);
  }

  function guard(req, res, sendJson) {
    if (!enabled) { sendJson(res, 404, { error: 'dev bridge kapali (yayin modu)' }); return false; }
    if (!isLoopback(req) || !originOk(req)) { sendJson(res, 403, { error: 'yalnizca yerel' }); return false; }
    return true;
  }

  async function readBody(req) {
    const chunks = [];
    let size = 0;
    for await (const c of req) {
      size += c.length;
      if (size > 1_000_000) throw new Error('govde cok buyuk');
      chunks.push(c);
    }
    return Buffer.concat(chunks).toString('utf8');
  }

  /** Suresi dolmussa (ya da zorlanirsa) refresh_token ile yenile. */
  async function validToken(force = false) {
    const s = await load();
    if (!s || !s.access_token) throw new Error('oturum yok - tarayicida uygulamayi ac');
    if (!force && Date.now() < (s.expires_at || 0) - 5000) return s.access_token;
    if (!s.refresh_token || !s.client_id) return s.access_token;
    const body = new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: s.refresh_token,
      client_id: s.client_id,
    });
    const r = await fetch(TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok || !data.access_token) throw new Error('yenileme basarisiz: ' + JSON.stringify(data));
    await save({
      ...s,
      access_token: data.access_token,
      refresh_token: data.refresh_token || s.refresh_token,
      scope: data.scope || s.scope,
      expires_at: Date.now() + (Number(data.expires_in || 3600) - 60) * 1000,
    });
    return session.access_token;
  }

  /**
   * @returns {Promise<boolean>} istek bu kopru tarafindan karsilandiysa true
   */
  return async function handle(p, url, req, res, sendJson) {
    if (!p.startsWith('/api/dev/')) return false;

    /* Tarayici oturumu sunucuya aynalar. */
    if (p === '/api/dev/session' && req.method === 'POST') {
      if (!guard(req, res, sendJson)) return true;
      let incoming;
      try { incoming = JSON.parse(await readBody(req)); } catch { return sendJson(res, 400, { error: 'gecersiz json' }), true; }
      if (!incoming || !incoming.access_token) return sendJson(res, 400, { error: 'access_token gerekli' }), true;
      await save({
        access_token: incoming.access_token,
        refresh_token: incoming.refresh_token || null,
        client_id: incoming.client_id || null,
        scope: incoming.scope || '',
        expires_at: Number(incoming.expires_at) || 0,
        profile: incoming.profile || null,
        savedAt: new Date().toISOString(),
      });
      console.log('  [dev] Spotify oturumu aynalandi'
        + (incoming.profile ? ` (${incoming.profile.id} / ${incoming.profile.country} / ${incoming.profile.product})` : ''));
      return sendJson(res, 200, { ok: true }), true;
    }

    /**
     * Oturumu BASKA bir yerel tarayiciya tasimak icin (ornegin arayuzu test
     * ederken). `full=1` jetonun kendisini dondurur - bu yuzden ayni loopback
     * + Origin korumasina tabi ve yalnizca gelistirme sunucusunda var.
     */
    if (p === '/api/dev/session' && url.searchParams.get('full') === '1') {
      if (!guard(req, res, sendJson)) return true;
      const s = await load();
      if (!s) return sendJson(res, 404, { error: 'oturum yok' }), true;
      return sendJson(res, 200, {
        token: {
          access_token: s.access_token,
          refresh_token: s.refresh_token,
          expires_at: s.expires_at,
          scope: s.scope,
        },
        client_id: s.client_id,
        profile: s.profile,
      }), true;
    }

    /* Oturumun durumu - jetonun kendisi ASLA donmez. */
    if (p === '/api/dev/session') {
      if (!guard(req, res, sendJson)) return true;
      const s = await load();
      return sendJson(res, 200, s ? {
        ok: true,
        scope: s.scope,
        clientId: s.client_id,
        profile: s.profile,
        expiresInSec: Math.round(((s.expires_at || 0) - Date.now()) / 1000),
        savedAt: s.savedAt,
      } : { ok: false }), true;
    }

    /**
     * Ham Spotify cagrisi. Ornek:
     *   /api/dev/spotify?path=/playlists/ID/tracks&limit=5
     * `path` disindaki tum sorgu parametreleri Spotify'a aynen gecer.
     */
    if (p === '/api/dev/spotify') {
      if (!guard(req, res, sendJson)) return true;
      const path = url.searchParams.get('path');
      if (!path) return sendJson(res, 400, { error: 'path gerekli' }), true;
      let token;
      try { token = await validToken(); } catch (err) { return sendJson(res, 400, { error: String(err.message || err) }), true; }

      const target = new URL(path.startsWith('http') ? path : 'https://api.spotify.com/v1' + path);
      for (const [k, v] of url.searchParams) {
        if (k !== 'path' && k !== '_raw') target.searchParams.set(k, v);
      }
      const t0 = Date.now();
      let r = await fetch(target, { headers: { Authorization: 'Bearer ' + token } });
      // Tarayici arka planda jetonu dondurmus olabilir; 401'de bir kez zorla yenile.
      if (r.status === 401) {
        try {
          token = await validToken(true);
          r = await fetch(target, { headers: { Authorization: 'Bearer ' + token } });
        } catch { /* yenilenemedi - 401'i oldugu gibi bildir */ }
      }
      const text = await r.text();
      let body = null;
      try { body = text ? JSON.parse(text) : null; } catch { body = text; }
      return sendJson(res, 200, {
        requested: target.pathname + target.search,
        status: r.status,
        ms: Date.now() - t0,
        retryAfter: r.headers.get('retry-after'),
        body,
      }), true;
    }

    return sendJson(res, 404, { error: 'bilinmeyen dev ucu' }), true;
  };
}
