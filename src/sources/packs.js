/** Girise gerek olmadan oynanabilen hazir sarki paketleri. */

import { fold, cleanTitle } from '../lib/text.js';

let indexCache = null;
const packCache = new Map();

export async function listPacks() {
  if (indexCache) return indexCache;
  const r = await fetch('/data/packs/index.json');
  if (!r.ok) throw new Error('paket listesi yuklenemedi');
  indexCache = await r.json();
  return indexCache;
}

/** Paket dosyasindaki ["Baslik","Sanatci"] cifitlerini ic bicime cevirir. */
export async function loadPack(id) {
  if (packCache.has(id)) return packCache.get(id);
  const r = await fetch(`/data/packs/${id}.json`);
  if (!r.ok) throw new Error('paket yuklenemedi: ' + id);
  const data = await r.json();

  const seen = new Set();
  const tracks = [];
  for (let i = 0; i < (data.tracks || []).length; i++) {
    const row = data.tracks[i];
    const title = Array.isArray(row) ? row[0] : row.title;
    const artist = Array.isArray(row) ? row[1] : row.artist;
    if (!title || !artist) continue;
    const key = fold(cleanTitle(title)) + '|' + fold(artist);
    if (seen.has(key)) continue;
    seen.add(key);
    tracks.push({
      id: `pack:${id}:${i}`,
      title: String(title),
      artists: [String(artist)],
      artist: String(artist),
      album: '',
      art: null,
      durationMs: 0,          // onizleme cozuldugunde doldurulur
      popularity: 60,
      uri: null,
      spotifyUrl: `https://open.spotify.com/search/${encodeURIComponent(artist + ' ' + title)}`,
      source: 'pack',
    });
  }
  const pack = { ...data, id, tracks };
  packCache.set(id, pack);
  return pack;
}
