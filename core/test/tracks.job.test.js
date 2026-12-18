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
