import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addTracksJob } from '../src/jobs/jobs/addTracks.js';
import { removeTrack } from '../src/tracks/trackService.js';

const ctx = { log: () => {}, progress: () => {}, signal: undefined };

test('addTracks rifiuta un videoId mancante', async () => {
  await assert.rejects(addTracksJob({ audio: ['it'], subtitles: [] }, ctx), /videoId/);
});

test('addTracks rifiuta liste vuote o assenti', async () => {
  await assert.rejects(addTracksJob({ videoId: 'x', audio: [], subtitles: [] }, ctx), /almeno una lingua/);
  await assert.rejects(addTracksJob({ videoId: 'x' }, ctx), /almeno una lingua/);
});

test('addTracks rifiuta liste che non sono array di lingue', async () => {
  await assert.rejects(addTracksJob({ videoId: 'x', audio: 'it', subtitles: [] }, ctx), /elenco/);
});

test('removeTrack rifiuta un tipo diverso da audio/subtitles', async () => {
  await assert.rejects(removeTrack('x', 'video', 'it'), /Tipo di traccia non valido/);
});

test('addTracks rifiuta codici lingua non validi', async () => {
  for (const bad of ['../x', 'IT', 'it/en', 'english', 'a']) {
    await assert.rejects(addTracksJob({ videoId: 'x', audio: [bad], subtitles: [] }, ctx), /Codice lingua non valido/);
    await assert.rejects(addTracksJob({ videoId: 'x', audio: [], subtitles: [bad] }, ctx), /Codice lingua non valido/);
  }
});

test('trackRelPath rifiuta lingua o estensione non ammesse', async () => {
  const { trackRelPath } = await import('../src/tracks/sidecars.js');
  assert.equal(trackRelPath('Ch/T [a].mp4', 'it', 'm4a'), 'Ch/T [a].it.m4a');
  assert.throws(() => trackRelPath('Ch/T [a].mp4', '../x', 'vtt'), /Codice lingua/);
  assert.throws(() => trackRelPath('Ch/T [a].mp4', 'it', 'webm'), /Estensione/);
});

test('planTracks scarta lingue con codici non validi', async () => {
  const { planTracks } = await import('../src/tracks/fetchTracks.js');
  const info = {
    language: 'en',
    formats: [{ format_id: '1', vcodec: 'none', acodec: 'a', language: 'fr', ext: 'm4a' }],
    subtitles: { fr: [{ ext: 'vtt' }] }
  };
  const plan = planTracks({ info, have: {}, wantAudio: ['fr', '../x'], wantSubtitles: ['fr', 'FR/..'], excluded: {} });
  assert.deepEqual(plan.audio.map((a) => a.lang), ['fr']);
  assert.deepEqual(plan.subtitles.map((a) => a.lang), ['fr']);
});

test('addTracks interrotto: le tracce finite prima dello stop finiscono nel catalogo', async () => {
  const { mkdtempSync, mkdirSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const path = await import('node:path');
  const dir = mkdtempSync(path.join(tmpdir(), 'ondo-job-lib-'));
  const { initLibrary, setLibraryOverride } = await import('../src/library.js');
  initLibrary(dir);
  setLibraryOverride(dir);
  const { updateCatalog, readCatalog } = await import('../src/catalog/catalogStore.js');
  const rel = 'Ch/T [v1].mp4';
  mkdirSync(path.join(dir, 'videos', 'Ch'), { recursive: true });
  writeFileSync(path.join(dir, 'videos', rel), 'x');
  await updateCatalog((cat) => {
    cat.videos.v1 = {
      id: 'v1', download: 'downloaded', presence: 'present', sources: [], title: 'T',
      channel: { id: 'c', name: 'Ch' }, webpageUrl: 'https://www.youtube.com/watch?v=v1',
      video: { localPath: rel }, tracks: { audio: [], subtitles: [] }
    };
  });
  const info = {
    language: 'en',
    formats: [],
    subtitles: { de: [{ ext: 'vtt' }] },
    automatic_captions: { it: [{ ext: 'vtt' }] }
  };
  const ctrl = new AbortController();
  const run = async (_paths, args) => {
    if (args.includes('--write-auto-subs')) {
      const out = args[args.indexOf('-o') + 1].replace(/%%/g, '%');
      writeFileSync(out.replace('%(ext)s', 'it.vtt'), 'WEBVTT\n');
      return;
    }
    ctrl.abort();
    throw new Error('aborted');
  };
  await assert.rejects(addTracksJob({ videoId: 'v1', audio: [], subtitles: ['it', 'de'] },
    { ...ctx, signal: ctrl.signal }, { resolveInfo: async () => ({ raw: info }), run }));
  const v = (await readCatalog()).videos.v1;
  assert.deepEqual(v.tracks.subtitles.map((s) => [s.lang, s.auto, s.file]), [['it', true, 'Ch/T [v1].it.vtt']]);
});
