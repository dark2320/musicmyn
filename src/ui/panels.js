/** Ayarlar ve Istatistik pencereleri. */

import { h, icon, clear } from '../lib/dom.js';
import { modal, toast, confirmDialog } from './overlay.js';
import { t, lang, setLang } from '../i18n.js';
import { rankFor, fmtScore } from '../game/scoring.js';
import { fetchBoard } from '../sources/leaderboard.js';
import { settings, setSetting, redirectUri, STAGE_PRESETS, MAX_VOLUME } from '../config.js';
import * as auth from '../sources/spotifyAuth.js';
import * as sp from '../sources/spotifyApi.js';
import * as store from '../lib/store.js';
import { clearPreviewCache } from '../sources/resolver.js';
import { clearGenreCache } from '../sources/genres.js';
import * as stats from '../game/stats.js';
import { player } from '../audio/player.js';
import { fmtClip } from '../lib/text.js';

/* ------------------------------- parcalar ------------------------------- */

function field(labelText, control, helpText) {
  return h('div.field',
    labelText ? h('label', labelText) : null,
    control,
    helpText ? h('div.help', helpText) : null,
  );
}

function switchRow(labelText, desc, value, onChange) {
  const tog = h('button.toggle' + (value ? '.on' : ''), { type: 'button', role: 'switch', 'aria-checked': String(!!value) });
  tog.addEventListener('click', () => {
    const next = !tog.classList.contains('on');
    tog.classList.toggle('on', next);
    tog.setAttribute('aria-checked', String(next));
    onChange(next);
  });
  return h('div.switch',
    h('div', h('div.sl', labelText), desc ? h('div.sd', desc) : null),
    tog,
  );
}

function segment(options, current, onPick) {
  const wrap = h('div.seg');
  for (const o of options) {
    const b = h('button', { type: 'button', class: o.value === current ? 'on' : '' }, o.label);
    b.addEventListener('click', () => {
      Array.from(wrap.children).forEach((c) => c.classList.remove('on'));
      b.classList.add('on');
      onPick(o.value);
    });
    wrap.appendChild(b);
  }
  return wrap;
}

function copyBox(text) {
  const btn = h('button.iconbtn', { type: 'button', style: { width: '30px', height: '30px' }, title: 'kopyala' }, icon('link', 14));
  btn.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(text);
      toast(t('copied'), 'ok', 1600);
    } catch {
      // Pano izni yoksa metni sec, kullanici Ctrl+C yapsin.
      const r = document.createRange();
      r.selectNodeContents(box.firstChild);
      const sel = getSelection();
      sel.removeAllRanges();
      sel.addRange(r);
    }
  });
  const box = h('div.codebox', h('span', text), btn);
  return box;
}

/* ------------------------------- ayarlar ------------------------------- */

export function openSettings(onChanged) {
  const s = settings();
  const body = h('div');

  const rebuild = () => {
    clear(body);
    const cur = settings();

    /* dil */
    body.appendChild(field(t('language'), segment(
      [{ value: 'tr', label: 'Turkce' }, { value: 'en', label: 'English' }],
      lang(),
      (v) => { setLang(v); rebuild(); if (onChanged) onChanged('lang'); },
    )));

    /* Spotify */
    body.appendChild(h('div.label', 'Spotify'));
    if (auth.isConnected()) {
      const profile = store.get('spotify:profile', null);
      body.appendChild(h('div.card.compact',
        h('div.ico.spotify', icon('spotify', 22)),
        h('div.body',
          h('div.title', t('connectedAs', { name: (profile && (profile.display_name || profile.id)) || 'Spotify' })),
          h('div.desc', player.spotifyState === 'ok' ? t('premiumOk')
            : player.spotifyReason === 'NO_PREMIUM' ? t('premiumNo') : ''),
        ),
      ));
      const diag = h('button.btn.block.mt', { type: 'button' }, icon('stats', 16), t('diagnose'));
      diag.addEventListener('click', () => openDiagnose());
      body.appendChild(diag);

      const out = h('button.btn.danger.block.mt', { type: 'button' }, t('disconnect'));
      out.addEventListener('click', async () => {
        if (!await confirmDialog({ title: t('disconnect'), message: 'Spotify baglantisi kesilecek.', confirmText: t('disconnect'), danger: true })) return;
        auth.logout();
        await player.releaseSpotify();
        rebuild();
        if (onChanged) onChanged('auth');
      });
      body.appendChild(out);
    } else {
      const idInput = h('input', { type: 'text', value: cur.spotifyClientId || '', placeholder: '0a1b2c3d4e5f...', spellcheck: 'false' });
      idInput.addEventListener('change', () => auth.setClientId(idInput.value));
      idInput.addEventListener('blur', () => auth.setClientId(idInput.value));
      body.appendChild(field(t('clientId'), idInput, t('clientIdHelp')));
      body.appendChild(copyBox(redirectUri()));

      const go = h('button.btn.spotify.block.mt', { type: 'button' }, icon('spotify', 18), t('connectSpotify'));
      go.addEventListener('click', async () => {
        auth.setClientId(idInput.value);
        if (!auth.clientId()) { toast(t('errNoClientId'), 'err'); return; }
        try { await auth.login('home'); } catch { toast(t('errAuth'), 'err'); }
      });
      body.appendChild(go);
    }

    /* ses */
    body.appendChild(h('div.label', t('audioEngine')));
    const modes = [
      { v: 'auto', l: t('audioAuto'), d: t('audioAutoDesc') },
      { v: 'spotify', l: t('audioSpotify'), d: '' },
      { v: 'preview', l: t('audioPreview'), d: '' },
      { v: 'soundcloud', l: t('audioSoundcloud'), d: '' },
    ];
    const opts = h('div.opts');
    for (const m of modes) {
      const o = h('button.opt' + (cur.audioMode === m.v ? '.on' : ''), { type: 'button' },
        h('div.dot'), h('div', h('div.t', m.l), m.d ? h('div.d', m.d) : null));
      o.addEventListener('click', () => {
        setSetting('audioMode', m.v);
        player.spotifyState = 'unknown';
        rebuild();
        if (onChanged) onChanged('audioMode');
      });
      opts.appendChild(o);
    }
    body.appendChild(opts);

    /* ses seviyesi - %300'e kadar */
    const maxPct = MAX_VOLUME * 100;
    const vol = h('input', {
      type: 'range', min: '0', max: String(maxPct), step: '5',
      value: String(Math.round(cur.volume * 100)),
    });
    const volLabel = h('label', `${t('volume')} — ${Math.round(cur.volume * 100)}%`);
    const volNote = h('div.help', { style: { color: 'var(--warn)' } }, t('volumeBoost'));
    volNote.style.display = cur.volume > 1 ? '' : 'none';
    vol.addEventListener('input', () => {
      const v = Number(vol.value) / 100;
      setSetting('volume', v);
      player.setVolume(v);
      volLabel.textContent = `${t('volume')} — ${vol.value}%`;
      volNote.style.display = v > 1 ? '' : 'none';
    });
    body.appendChild(h('div.field.mt', volLabel, vol, volNote));

    /* onizleme magazasi */
    const sel = h('select',
      ...['TR', 'US', 'GB', 'DE', 'FR', 'NL', 'JP', 'KR', 'BR', 'RU'].map((c) =>
        h('option', { value: c, selected: cur.itunesCountry === c }, c)),
    );
    sel.addEventListener('change', () => setSetting('itunesCountry', sel.value));
    body.appendChild(field(t('itunesCountry'), sel, t('itunesCountryHelp')));

    /* sure merdiveni */
    const presetSel = h('select',
      ...Object.entries(STAGE_PRESETS).map(([k, v]) =>
        h('option', { value: k, selected: cur.stagePreset === k }, `${k} — ${v.map(fmtClip).join(' · ')}`)),
    );
    presetSel.addEventListener('change', () => {
      setSetting('stagePreset', presetSel.value);
      setSetting('stages', STAGE_PRESETS[presetSel.value].slice());
      if (onChanged) onChanged('stages');
    });
    body.appendChild(field(t('ladder'), presetSel));

    /* SoundCloud */
    const scInput = h('input', { type: 'url', value: cur.soundcloudUrl || '', placeholder: 'https://soundcloud.com/.../sets/...' });
    scInput.addEventListener('change', () => setSetting('soundcloudUrl', scInput.value.trim()));
    body.appendChild(field(t('soundcloudUrlLabel'), scInput, t('soundcloudUrlHint')));

    /* anahtarlar */
    body.appendChild(h('div.divider'));
    body.appendChild(switchRow(t('autoplay'), null, cur.autoplayOnLoad, (v) => setSetting('autoplayOnLoad', v)));
    body.appendChild(switchRow(t('privateMode'), t('privateModeDesc'), cur.privateMode, (v) => {
      setSetting('privateMode', v);
      // Gizli mod acilinca varsa acik SDK cihazini kapat, yoksa Spotify'da
      // "Musicmyn" cihazi gorunmeye devam eder.
      if (v) player.releaseSpotify(); else player.spotifyState = 'unknown';
    }));
    body.appendChild(switchRow(t('lbOptIn'), t('lbOptInDesc'), cur.leaderboardOptIn, (v) => setSetting('leaderboardOptIn', v)));

    /* bakim */
    body.appendChild(h('div.divider'));
    const cacheBtn = h('button.btn.block', { type: 'button' }, icon('refresh', 16), t('clearCache'));
    cacheBtn.addEventListener('click', () => {
      // Her iki onbellegin de BELLEK ICI kopyasi var; yalnizca localStorage'i
      // silmek yetmez - sonraki yazma eski veriyi geri yazar ve temizlik tutmaz.
      clearPreviewCache();
      clearGenreCache();
      store.purgePrefix('cache:');
      toast(t('clearCache') + ' ✓', 'ok');
    });
    body.appendChild(cacheBtn);

    const statsBtn = h('button.btn.danger.block.mt', { type: 'button' }, t('resetStats'));
    statsBtn.addEventListener('click', async () => {
      if (!await confirmDialog({ title: t('resetStats'), message: t('confirmReset'), confirmText: t('resetStats'), danger: true })) return;
      stats.reset();
      toast('✓', 'ok');
    });
    body.appendChild(statsBtn);

    body.appendChild(h('div.footnote',
      'Musicmyn · ',
      h('span.faint', 'Spotify Premium + Web Playback SDK / iTunes + Deezer onizleme'),
    ));
  };

  rebuild();
  return modal({ title: t('settings'), body });
}

/* ---------------------------- istatistikler ---------------------------- */

export function openStats() {
  const s = stats.read();
  const body = h('div');
  const { rank, next, progress } = rankFor(s.score);

  // Rutbe seridi: toplam puan ve bir sonraki rutbeye kalan yol.
  body.appendChild(h('div.rankcard',
    h('div.rankhead',
      h('div',
        h('div.rankname', lang() === 'en' ? rank.en : rank.tr),
        h('div.rankscore', fmtScore(s.score) + ' ' + t('points')),
      ),
      h('div.rankbest', h('span.k', t('bestRun')), h('span.v', fmtScore(s.bestRun))),
    ),
    next ? h('div.rankbar', h('i', { style: { width: Math.round(progress * 100) + '%' } })) : null,
    next ? h('div.ranknext', (lang() === 'en' ? next.en : next.tr) + ' · ' + fmtScore(next.min - s.score)) : null,
  ));

  body.appendChild(h('div.statgrid',
    h('div.statbox', h('div.v', s.played), h('div.k', t('statPlayed'))),
    h('div.statbox', h('div.v', stats.winRate(s) + '%'), h('div.k', t('statWin'))),
    h('div.statbox', h('div.v', s.streak), h('div.k', t('statStreak'))),
    h('div.statbox', h('div.v', s.best), h('div.k', t('statBest'))),
  ));

  const stages = settings().stages;
  const counts = [];
  for (let i = 1; i <= stages.length; i++) counts.push({ key: String(i), label: fmtClip(stages[i - 1]), n: s.dist[String(i)] || 0 });
  counts.push({ key: 'fail', label: '✕', n: s.fails || 0, fail: true });
  const max = Math.max(1, ...counts.map((c) => c.n));

  if (!s.played) {
    body.appendChild(h('div.empty-state', h('div', t('noStats'))));
  } else {
    body.appendChild(h('div.label', t('distribution')));
    const dist = h('div.dist');
    for (const c of counts) {
      dist.appendChild(h('div.distrow' + (c.fail ? '.fail' : ''),
        h('div.lbl', c.label),
        h('div.bar', h('div.fill', { style: { width: Math.max(6, (c.n / max) * 100) + '%' } }, c.n || '')),
      ));
    }
    body.appendChild(dist);
  }

  return modal({ title: t('stats'), body });
}

/* ------------------------------ teshis ------------------------------ */

/**
 * Her Spotify ucunu tek tek dener. 403/401 gibi hatalarin sebebini uzaktan
 * tahmin etmek yerine olcup gostermek icin - hangi ucun engellendigi
 * dogrudan goruluyor.
 */
export function openDiagnose() {
  const body = h('div');
  const listEl = h('div.diag');
  const run = h('button.btn.primary.block', { type: 'button' }, icon('refresh', 16), t('diagnoseRun'));

  const start = async () => {
    run.disabled = true;
    run.textContent = t('diagnoseRunning');
    clear(listEl);
    listEl.appendChild(h('div.loading-state', h('div.spinner')));
    let results;
    try {
      results = await sp.diagnose();
    } catch (err) {
      clear(listEl);
      listEl.appendChild(h('div.empty-state', String(err.message || err)));
      run.disabled = false; run.textContent = t('diagnoseRun');
      return;
    }
    clear(listEl);
    for (const r of results) {
      listEl.appendChild(h('div.diagrow' + (r.ok ? '.ok' : '.bad'),
        h('div.dmark', r.ok ? icon('check', 14) : icon('close', 14)),
        h('div.dbody',
          h('div.dname', r.name),
          r.ok
            ? h('div.dmsg', t('diagnoseOk') + ' · ' + r.ms + 'ms' + (r.note ? ' · ' + r.note : ''))
            : h('div.dmsg', 'HTTP ' + (r.status || '?') + ' — ' + (r.message || '') + (r.note ? '  (' + r.note + ')' : '')),
        ),
      ));
    }
    run.disabled = false;
    run.textContent = t('diagnoseRun');
  };

  run.addEventListener('click', start);
  body.appendChild(h('div.field', h('div.help', t('diagnoseDesc'))));
  body.appendChild(run);
  body.appendChild(listEl);

  const re = h('button.btn.block.mt-lg', { type: 'button' }, icon('spotify', 16), t('reconnect'));
  re.addEventListener('click', async () => {
    auth.logout();
    await player.releaseSpotify();
    try { await auth.login('home'); } catch { toast(t('errAuth'), 'err'); }
  });
  body.appendChild(re);
  body.appendChild(h('div.help', { style: { marginTop: '8px' } }, t('reconnectDesc')));

  start();
  return modal({ title: t('diagnose'), body });
}

/* ---------------------------- skor tablosu ---------------------------- */

export function openLeaderboard(initialScope = 'all') {
  const body = h('div');
  const listEl = h('div.lb');
  let scope = initialScope;

  const me = store.get('spotify:profile', null);

  const scopes = h('div.seg',
    ...[['all', t('lbAll')], ['week', t('lbWeek')], ['today', t('lbToday')]].map(([v, label]) => {
      const b = h('button', { type: 'button', class: v === scope ? 'on' : '' }, label);
      b.addEventListener('click', () => {
        scope = v;
        Array.from(b.parentElement.children).forEach((c) => c.classList.remove('on'));
        b.classList.add('on');
        load();
      });
      return b;
    }),
  );

  const row = (e, isMe) => h('div.lbrow' + (isMe ? '.me' : ''),
    h('div.lbr', e.rank <= 3 ? h('span.medal.m' + e.rank, String(e.rank)) : String(e.rank)),
    h('div.lbn',
      h('div.lbname', e.name || '—'),
      h('div.lbmeta', `${e.solved}/${e.played}` + (e.pool ? ' · ' + e.pool : '')),
    ),
    h('div.lbs', fmtScore(e.score)),
  );

  function load() {
    clear(listEl);
    listEl.appendChild(h('div.loading-state', h('div.spinner')));
    fetchBoard(scope).then((data) => {
      clear(listEl);
      if (data.error) {
        listEl.appendChild(h('div.empty-state', t('lbFailed'), h('div.tiny.mt', data.error)));
        return;
      }
      if (!data.entries.length) {
        listEl.appendChild(h('div.empty-state', t('lbEmpty')));
      } else {
        for (const e of data.entries) listEl.appendChild(row(e, me && e.uid === me.id));
      }
      // Kullanici ilk 100'de degilse kendi sirasini ayrica goster.
      if (data.you && !data.entries.some((e) => e.uid === data.you.uid)) {
        listEl.appendChild(h('div.lbsep', '···'));
        listEl.appendChild(row(data.you, true));
      }
      if (!me) listEl.appendChild(h('div.tiny.faint.center.mt', t('lbNeedSpotify')));
    });
  }

  body.appendChild(scopes);
  body.appendChild(listEl);
  load();
  return modal({ title: t('leaderboard'), body });
}
