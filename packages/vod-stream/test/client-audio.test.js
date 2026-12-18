// Le decisioni del client (quale sorgente caricare, quali qualità offrire,
// quale traccia del player corrisponde a una lingua) sono funzioni pure: si
// provano qui senza browser. Il resto (eventi del <video>, hls.js) si prova a
// mano con example/.
//
//   npm test

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chooseSource, listQualities, findTrackIndex } from '../src/client/index.js';

const MASTER = 'http://h/stream/v/master.m3u8';
const TRACKS = [
  { id: 'orig', lang: 'en', label: 'Originale', default: true },
  { id: 'it', lang: 'it', label: 'Italiano', default: false }
];

// Il contesto di un video con HLS possibile e file leggibile.
function ctx(over = {}) {
  return {
    directUrl: 'http://h/files/v.mp4',
    directBroken: false,
    directPlayable: true,
    preferHls: false,
    hlsPossible: true,
    masterUrl: MASTER,
    audioUrl: 'http://h/stream/v/audio/index.m3u8',
    renditions: ['360p', '720p'],
    audioTracks: [],
    audioTrack: 'orig',
    ...over
  };
}

// ── Senza tracce extra: le scelte di sempre.

test('senza tracce: auto usa il file se leggibile', () => {
  assert.deepEqual(chooseSource('auto', ctx()), { mode: 'direct', url: 'http://h/files/v.mp4', quality: 'auto' });
});

test('senza tracce: auto usa il master se il file non è leggibile o si preferisce HLS', () => {
  assert.deepEqual(chooseSource('auto', ctx({ directPlayable: false })), { mode: 'hls', url: MASTER, quality: 'auto' });
  assert.deepEqual(chooseSource('auto', ctx({ preferHls: true })), { mode: 'hls', url: MASTER, quality: 'auto' });
});

test('senza tracce: original, una qualità, audio', () => {
  assert.deepEqual(chooseSource('original', ctx({ directPlayable: false })), { mode: 'direct', url: 'http://h/files/v.mp4', quality: 'original' });
  assert.deepEqual(chooseSource('720p', ctx()), { mode: 'hls', url: 'http://h/stream/v/720p/index.m3u8', quality: '720p' });
  assert.deepEqual(chooseSource('audio', ctx()), { mode: 'hls', url: 'http://h/stream/v/audio/index.m3u8', quality: 'audio' });
});

test('senza tracce: qualità sconosciuta → auto; senza master → file', () => {
  assert.deepEqual(chooseSource('4320p', ctx()), { mode: 'direct', url: 'http://h/files/v.mp4', quality: 'auto' });
  assert.deepEqual(chooseSource('auto', ctx({ masterUrl: null, audioUrl: null, renditions: [], directPlayable: false })),
    { mode: 'direct', url: 'http://h/files/v.mp4', quality: 'auto' });
  assert.equal(chooseSource('auto', ctx({ masterUrl: null, directUrl: undefined })), null);
});

test('senza tracce: elenco delle qualità', () => {
  assert.deepEqual(listQualities(ctx()), ['auto', 'original', '720p', '360p', 'audio']);
  assert.deepEqual(listQualities(ctx({ hlsPossible: false })), ['auto', 'original']);
  assert.deepEqual(listQualities(ctx({ directPlayable: false })), ['auto', '720p', '360p', 'audio']);
});

// ── Con tracce extra.

test('con tracce e lingua originale: il file resta possibile, le qualità fisse tengono il gruppo audio', () => {
  const c = ctx({ audioTracks: TRACKS });
  assert.deepEqual(chooseSource('auto', c), { mode: 'direct', url: 'http://h/files/v.mp4', quality: 'auto' });
  assert.deepEqual(chooseSource('720p', c), { mode: 'hls', url: 'http://h/stream/v/master-720p.m3u8', quality: '720p' });
  assert.deepEqual(chooseSource('audio', c), { mode: 'hls', url: 'http://h/stream/v/a-orig/index.m3u8', quality: 'audio' });
  assert.deepEqual(listQualities(c), ['auto', 'original', '720p', '360p', 'audio']);
});

test('con un\'altra lingua: mai il file, audio nella lingua scelta', () => {
  const c = ctx({ audioTracks: TRACKS, audioTrack: 'it' });
  assert.deepEqual(chooseSource('auto', c), { mode: 'hls', url: MASTER, quality: 'auto' });
  assert.deepEqual(chooseSource('original', c), { mode: 'hls', url: MASTER, quality: 'auto' });
  assert.deepEqual(chooseSource('720p', c), { mode: 'hls', url: 'http://h/stream/v/master-720p.m3u8', quality: '720p' });
  assert.deepEqual(chooseSource('audio', c), { mode: 'hls', url: 'http://h/stream/v/a-it/index.m3u8', quality: 'audio' });
  assert.deepEqual(listQualities(c), ['auto', '720p', '360p', 'audio']);
});

test('id di traccia codificato negli URL', () => {
  const c = ctx({ audioTracks: [...TRACKS, { id: 'pt-BR', lang: 'pt', label: 'Português', default: false }], audioTrack: 'pt-BR' });
  assert.equal(chooseSource('audio', c).url, 'http://h/stream/v/a-pt-BR/index.m3u8');
});

// ── Corrispondenza tra le tracce di info.json e quelle del player.

test('findTrackIndex: per nome e lingua, poi per nome, poi per posizione', () => {
  const player = [{ name: 'Originale', lang: 'en' }, { name: 'Italiano', lang: 'it' }];
  assert.equal(findTrackIndex(player, TRACKS, 'it'), 1);
  assert.equal(findTrackIndex(player, TRACKS, 'orig'), 0);
  // hls.js/Safari a volte non riportano la lingua.
  assert.equal(findTrackIndex([{ name: 'Originale' }, { name: 'Italiano' }], TRACKS, 'it'), 1);
  // Nomi diversi ma stesso numero di tracce: l'ordine del master.
  assert.equal(findTrackIndex([{ name: 'a' }, { name: 'b' }], TRACKS, 'it'), 1);
  assert.equal(findTrackIndex([{ name: 'a' }], TRACKS, 'it'), -1);
  assert.equal(findTrackIndex(player, TRACKS, 'xx'), -1);
});

test('findTrackIndex: due tracce con lo stesso nome si distinguono per lingua', () => {
  const tracks = [{ id: 'orig', lang: 'en', label: 'Originale' }, { id: 'a', lang: 'it', label: 'Doppiaggio' }, { id: 'b', lang: 'fr', label: 'Doppiaggio' }];
  const player = [{ name: 'Originale', lang: 'en' }, { name: 'Doppiaggio', lang: 'it' }, { name: 'Doppiaggio', lang: 'fr' }];
  assert.equal(findTrackIndex(player, tracks, 'b'), 2);
});
