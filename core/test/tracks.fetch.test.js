import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  audioTrackSelector,
  subtitleArgs,
  planTracks,
  fetchTracks,
  tracksAfterFetch,
  addTracksAfterDownload,
  runTrackStep
} from '../src/tracks/fetchTracks.js';

const info = JSON.parse(readFileSync(new URL('./fixtures/info-multiaudio.json', import.meta.url)));
const URL_VIDEO = 'https://www.youtube.com/watch?v=abc';
const VIDEO_REL = 'Ch/Titolo 100% [abc].mp4';

function library() {
  const videosDir = mkdtempSync(join(tmpdir(), 'ondo-fetch-'));
  mkdirSync(join(videosDir, 'Ch'));
  writeFileSync(join(videosDir, VIDEO_REL), 'video');
  const paths = { videosDir, cookiesPath: null, ffmpegLocation: null, ytdlpBinaryPath: 'yt-dlp' };
  return { videosDir, paths, dir: join(videosDir, 'Ch') };
}

// Il percorso di uscita che yt-dlp riceverebbe con `-o`, riportato alla forma
// letterale (`%%` → `%`) come farebbe yt-dlp stesso.
function outputOf(args) {
  return args[args.indexOf('-o') + 1].replace(/%%/g, '%');
}

test('selettore audio senza DRC, m4a preferito', () => {
  assert.equal(audioTrackSelector('it'), 'ba[language=it][format_id!*=drc][ext=m4a]/ba[language=it][format_id!*=drc]');
});

test('argomenti dei sottotitoli: un solo tipo, codice esatto, vtt', () => {
  assert.deepEqual(subtitleArgs({ code: 'en-orig', auto: true }),
    ['--skip-download', '--write-auto-subs', '--sub-langs', 'en-orig', '--sub-format', 'vtt']);
  assert.deepEqual(subtitleArgs({ code: 'it', auto: false }),
    ['--skip-download', '--write-subs', '--sub-langs', 'it', '--sub-format', 'vtt']);
});

test('planTracks salta originale, presenti, escluse, non disponibili', () => {
  const p = planTracks({ info, have: { audio: [], subtitles: ['de'] },
    wantAudio: ['en', 'it', 'ja'], wantSubtitles: ['it', 'de', 'fr'],
    excluded: { audio: [], subtitles: ['fr'] } });
  assert.deepEqual(p.audio, [{ lang: 'it', code: 'it' }]);
  assert.deepEqual(p.subtitles, [{ lang: 'it', code: 'it', auto: true }]);
});

test('planTracks: audio già presente o escluso non si riscarica', () => {
  const base = { info, wantAudio: ['it'], wantSubtitles: [] };
  assert.deepEqual(planTracks({ ...base, have: { audio: ['it'], subtitles: [] } }).audio, []);
  assert.deepEqual(planTracks({ ...base, have: { audio: [], subtitles: [] }, excluded: { audio: ['it'], subtitles: [] } }).audio, []);
});

test('fetchTracks: rinomina sul nome finale, pulisce i VTT automatici', async () => {
  const { videosDir, paths, dir } = library();
  const calls = [];
  const run = async (_paths, args) => {
    calls.push(args);
    const out = outputOf(args);
    if (args.includes('--write-auto-subs')) {
      writeFileSync(out.replace('%(ext)s', 'it.vtt'),
        'WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nciao\n\n00:00:02.000 --> 00:00:03.000\nciao\nmondo\n');
    } else {
      writeFileSync(out.replace('%(ext)s', 'm4a'), 'audio');
    }
  };
  const plan = { audio: [{ lang: 'it', code: 'it' }], subtitles: [{ lang: 'it', code: 'it', auto: true }] };
  const res = await fetchTracks({ paths, url: URL_VIDEO, videoRel: VIDEO_REL, plan, run });

  assert.deepEqual(res, { added: { audio: ['it'], subtitles: [{ lang: 'it', auto: true }] }, failed: [] });
  assert.deepEqual(readdirSync(dir).sort(), ['Titolo 100% [abc].it.m4a', 'Titolo 100% [abc].it.vtt', 'Titolo 100% [abc].mp4']);
  assert.ok(!readFileSync(join(dir, 'Titolo 100% [abc].it.vtt'), 'utf8').match(/ciao\nmondo/));
  // il `%` del titolo arriva a yt-dlp raddoppiato: è letterale, non un campo
  assert.ok(calls[0][calls[0].indexOf('-o') + 1].includes('Titolo 100%% [abc].it.__tmp.%(ext)s'));
  // niente archivio, info.json o copertine: è solo una traccia
  for (const args of calls) {
    for (const flag of ['--download-archive', '--write-info-json', '--write-thumbnail']) assert.ok(!args.includes(flag));
    assert.equal(args.at(-1), URL_VIDEO);
  }
  assert.ok(calls[0].includes(audioTrackSelector('it')));
});

test('fetchTracks: una voce che fallisce non ferma le altre', async () => {
  const { paths, dir } = library();
  const run = async (_paths, args) => {
    if (!args.includes('--write-subs')) {
      writeFileSync(outputOf(args).replace('%(ext)s', 'm4a.part'), 'mezzo');
      throw new Error('HTTP 403');
    }
    writeFileSync(outputOf(args).replace('%(ext)s', 'de.vtt'), 'WEBVTT\n');
  };
  const plan = { audio: [{ lang: 'it', code: 'it' }], subtitles: [{ lang: 'de', code: 'de', auto: false }] };
  const res = await fetchTracks({ paths, url: URL_VIDEO, videoRel: VIDEO_REL, plan, run });
  assert.deepEqual(res.added, { audio: [], subtitles: [{ lang: 'de', auto: false }] });
  assert.equal(res.failed.length, 1);
  assert.equal(res.failed[0].kind, 'audio');
  assert.equal(res.failed[0].lang, 'it');
  assert.match(res.failed[0].error, /403/);
  assert.deepEqual(readdirSync(dir).sort(), ['Titolo 100% [abc].de.vtt', 'Titolo 100% [abc].mp4']);
});

test('fetchTracks: ripiego coi cookie dopo il primo fallimento', async () => {
  const { paths } = library();
  paths.cookiesPath = '/c/cookies.txt';
  const calls = [];
  const run = async (_paths, args) => {
    calls.push(args);
    if (!args.includes('--cookies')) throw new Error('privato');
    writeFileSync(outputOf(args).replace('%(ext)s', 'opus'), 'audio');
  };
  const res = await fetchTracks({ paths, url: URL_VIDEO, videoRel: VIDEO_REL, plan: { audio: [{ lang: 'it', code: 'it' }], subtitles: [] }, run });
  assert.equal(calls.length, 2);
  assert.deepEqual(res.added.audio, ['it']);
  assert.ok(existsSync(join(paths.videosDir, 'Ch', 'Titolo 100% [abc].it.opus')));
});

test('abort: nessun temporaneo resta accanto al video', async () => {
  const { paths, dir } = library();
  const ctrl = new AbortController();
  const run = async (_paths, args) => {
    writeFileSync(outputOf(args).replace('%(ext)s', 'm4a.part'), 'mezzo');
    ctrl.abort();
    throw new Error('The operation was aborted');
  };
  const plan = { audio: [{ lang: 'it', code: 'it' }], subtitles: [{ lang: 'it', code: 'it', auto: true }] };
  await assert.rejects(fetchTracks({ paths, url: URL_VIDEO, videoRel: VIDEO_REL, plan, run, signal: ctrl.signal }));
  assert.deepEqual(readdirSync(dir), ['Titolo 100% [abc].mp4']);
});

test('tracksAfterFetch: disco più il flag auto dei sottotitoli appena aggiunti', () => {
  const { videosDir, dir } = library();
  writeFileSync(join(dir, 'Titolo 100% [abc].it.m4a'), '');
  writeFileSync(join(dir, 'Titolo 100% [abc].it.vtt'), '');
  writeFileSync(join(dir, 'Titolo 100% [abc].de.vtt'), '');
  const previous = { audio: [], subtitles: [{ lang: 'it', auto: false }, { lang: 'de', auto: true }] };
  const t = tracksAfterFetch(videosDir, VIDEO_REL, previous, { audio: ['it'], subtitles: [{ lang: 'it', auto: true }] });
  assert.deepEqual(t.audio.map((a) => [a.lang, a.codec]), [['it', 'aac']]);
  assert.deepEqual(t.subtitles.map((s) => [s.lang, s.auto]), [['de', true], ['it', true]]);
  assert.equal(t.subtitles[1].file, 'Ch/Titolo 100% [abc].it.vtt');
});

test('fetchTracks: 429 sui sottotitoli, pausa e un solo nuovo tentativo', async () => {
  const { paths, dir } = library();
  let calls = 0;
  const logs = [];
  const run = async (_paths, args) => {
    calls += 1;
    if (calls === 1) throw new Error('ERROR: HTTP Error 429: Too Many Requests');
    writeFileSync(outputOf(args).replace('%(ext)s', 'it.vtt'), 'WEBVTT\n');
  };
  const plan = { audio: [], subtitles: [{ lang: 'it', code: 'it', auto: false }] };
  const res = await fetchTracks({ paths, url: URL_VIDEO, videoRel: VIDEO_REL, plan, run, retryDelayMs: 1, onLog: (l) => logs.push(l) });
  assert.equal(calls, 2);
  assert.deepEqual(res, { added: { audio: [], subtitles: [{ lang: 'it', auto: false }] }, failed: [] });
  assert.ok(logs.some((l) => l.includes('429')));
  assert.ok(existsSync(join(dir, 'Titolo 100% [abc].it.vtt')));
});

test('fetchTracks: 429 ripetuto finisce tra i falliti', async () => {
  const { paths } = library();
  let calls = 0;
  const run = async () => { calls += 1; throw new Error('HTTP Error 429'); };
  const plan = { audio: [], subtitles: [{ lang: 'it', code: 'it', auto: true }] };
  const res = await fetchTracks({ paths, url: URL_VIDEO, videoRel: VIDEO_REL, plan, run, retryDelayMs: 1 });
  assert.equal(calls, 2);
  assert.equal(res.failed.length, 1);
});

test('fetchTracks: interruzione durante la pausa del 429 rilancia', async () => {
  const { paths, dir } = library();
  const ctrl = new AbortController();
  let calls = 0;
  const run = async () => { calls += 1; setTimeout(() => ctrl.abort(), 5); throw new Error('HTTP Error 429'); };
  const plan = { audio: [], subtitles: [{ lang: 'it', code: 'it', auto: true }] };
  await assert.rejects(fetchTracks({ paths, url: URL_VIDEO, videoRel: VIDEO_REL, plan, run, retryDelayMs: 60000, signal: ctrl.signal }));
  assert.equal(calls, 1);
  assert.deepEqual(readdirSync(dir), ['Titolo 100% [abc].mp4']);
});

const wantIt = (kind) => (kind === 'audio' ? ['it'] : []);

test('addTracksAfterDownload: scheda assente, nessun errore, tracce dal disco', async () => {
  const { paths, dir } = library();
  writeFileSync(join(dir, 'Titolo 100% [abc].de.vtt'), '');
  const t = await addTracksAfterDownload(paths, { videoId: 'abc', url: URL_VIDEO, videoRel: VIDEO_REL, info },
    { readCatalogFn: async () => ({ videos: {} }), wanted: () => [], run: async () => { throw new Error('non deve partire'); } });
  assert.deepEqual(t.audio, []);
  assert.deepEqual(t.subtitles.map((s) => s.lang), ['de']);
});

test('addTracksAfterDownload: traccia fallita → avviso nel log, nessun errore', async () => {
  const { paths } = library();
  const logs = [];
  const t = await addTracksAfterDownload(paths, { videoId: 'abc', url: URL_VIDEO, videoRel: VIDEO_REL, info, onLog: (l) => logs.push(l) },
    { readCatalogFn: async () => ({ videos: {} }), wanted: wantIt, run: async () => { throw new Error('HTTP 403'); } });
  assert.deepEqual(t.audio, []);
  assert.ok(logs.some((l) => /^⚠ Traccia audio it non scaricata: .*403/.test(l)), logs.join('\n'));
});

test('addTracksAfterDownload: l\'interruzione rilancia', async () => {
  const { paths } = library();
  const ctrl = new AbortController();
  const run = async () => { ctrl.abort(); throw new Error('aborted'); };
  await assert.rejects(addTracksAfterDownload(paths, { videoId: 'abc', url: URL_VIDEO, videoRel: VIDEO_REL, info, signal: ctrl.signal },
    { readCatalogFn: async () => ({ videos: {} }), wanted: wantIt, run }));
});

test('runTrackStep: interruzione nelle tracce non butta il video', async () => {
  const { paths, dir } = library();
  writeFileSync(join(dir, 'Titolo 100% [abc].en.vtt'), '');
  const ctrl = new AbortController();
  const logs = [];
  const run = async () => { ctrl.abort(); throw new Error('aborted'); };
  const previous = { audio: [], subtitles: [{ lang: 'en', auto: true }] };
  const t = await runTrackStep(paths,
    { videoId: 'abc', url: URL_VIDEO, videoRel: VIDEO_REL, info, signal: ctrl.signal, onLog: (l) => logs.push(l) },
    { readCatalogFn: async () => ({ videos: { abc: { tracks: previous } } }), wanted: wantIt, run });
  assert.ok(logs.includes('■ Tracce interrotte: il video resta scaricato.'));
  assert.deepEqual(t.subtitles.map((s) => [s.lang, s.auto]), [['en', true]]);
  assert.deepEqual(readdirSync(dir).sort(), ['Titolo 100% [abc].en.vtt', 'Titolo 100% [abc].mp4']);
});

test('fetchTracks: all\'interruzione l\'errore porta con sé le tracce già finite', async () => {
  const { paths } = library();
  const ctrl = new AbortController();
  const run = async (_paths, args) => {
    if (args.includes('--write-auto-subs')) {
      writeFileSync(outputOf(args).replace('%(ext)s', 'it.vtt'), 'WEBVTT\n');
      return;
    }
    ctrl.abort();
    throw new Error('aborted');
  };
  const plan = { audio: [], subtitles: [{ lang: 'it', code: 'it', auto: true }, { lang: 'de', code: 'de', auto: false }] };
  const err = await fetchTracks({ paths, url: URL_VIDEO, videoRel: VIDEO_REL, plan, run, signal: ctrl.signal })
    .then(() => null, (e) => e);
  assert.ok(err);
  assert.deepEqual(err.added, { audio: [], subtitles: [{ lang: 'it', auto: true }] });
});

test('runTrackStep: interrotto dopo un sottotitolo automatico, il flag resta', async () => {
  const { paths } = library();
  const ctrl = new AbortController();
  const run = async (_paths, args) => {
    if (args.includes('--write-auto-subs')) {
      writeFileSync(outputOf(args).replace('%(ext)s', 'it.vtt'), 'WEBVTT\n');
      return;
    }
    ctrl.abort();
    throw new Error('aborted');
  };
  const wanted = (kind) => (kind === 'subtitles' ? ['it', 'de'] : []);
  const infoDe = { ...info, subtitles: { ...info.subtitles, de: [{ ext: 'vtt' }] } };
  const t = await runTrackStep(paths,
    { videoId: 'abc', url: URL_VIDEO, videoRel: VIDEO_REL, info: infoDe, signal: ctrl.signal },
    { readCatalogFn: async () => ({ videos: {} }), wanted, run });
  assert.deepEqual(t.subtitles.map((s) => [s.lang, s.auto]), [['it', true]]);
});

test('runTrackStep: col titolo cambiato le tracce passano al nuovo nome', async () => {
  const { paths, dir } = library();
  writeFileSync(join(dir, 'Vecchio [abc].it.m4a'), 'a');
  writeFileSync(join(dir, 'Vecchio [abc].en.vtt'), 'v');
  writeFileSync(join(dir, 'Vecchio [abc].de.vtt'), 'vecchio');
  writeFileSync(join(dir, 'Titolo 100% [abc].de.vtt'), 'nuovo'); // già al nuovo nome: non si tocca
  const previous = {
    audio: [{ lang: 'it', file: 'Ch/Vecchio [abc].it.m4a' }],
    subtitles: [
      { lang: 'en', file: 'Ch/Vecchio [abc].en.vtt', auto: true },
      { lang: 'de', file: 'Ch/Vecchio [abc].de.vtt', auto: false }
    ]
  };
  const t = await runTrackStep(paths, { videoId: 'abc', url: URL_VIDEO, videoRel: VIDEO_REL, info },
    { readCatalogFn: async () => ({ videos: { abc: { tracks: previous } } }), wanted: () => [], run: async () => { throw new Error('non deve partire'); } });
  assert.deepEqual(t.audio.map((a) => a.file), ['Ch/Titolo 100% [abc].it.m4a']);
  assert.deepEqual(t.subtitles.map((s) => [s.file, s.auto]),
    [['Ch/Titolo 100% [abc].de.vtt', false], ['Ch/Titolo 100% [abc].en.vtt', true]]);
  assert.equal(readFileSync(join(dir, 'Titolo 100% [abc].de.vtt'), 'utf8'), 'nuovo');
  assert.ok(!existsSync(join(dir, 'Vecchio [abc].it.m4a')));
  assert.ok(!existsSync(join(dir, 'Vecchio [abc].en.vtt')));
});
