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
