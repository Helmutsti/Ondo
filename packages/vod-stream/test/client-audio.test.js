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

// ── attachVideo con un <video> e un hls.js finti: cambi sovrapposti.

import { attachVideo } from '../src/client/index.js';

const INFO = {
  mimeType: 'video/mp4; codecs="avc1.64001f, mp4a.40.2"', container: 'video/mp4', videoCodec: 'h264',
  renditions: [{ name: '360p' }, { name: '720p' }], masterPlaylist: 'master.m3u8', audioPlaylist: 'audio/index.m3u8',
  audioTracks: TRACKS
};

function fakeVideo() {
  const listeners = new Map();
  return {
    src: '', currentTime: 10, paused: true, playbackRate: 1, defaultPlaybackRate: 1, videoWidth: 640, error: null,
    canPlayType: (t) => (t.startsWith('video/mp4') ? 'probably' : ''), // niente HLS nativo: Chrome
    addEventListener(t, fn) { listeners.set(fn, t); },
    removeEventListener(t, fn) { listeners.delete(fn); },
    removeAttribute(a) { if (a === 'src') this.src = ''; },
    load() {}, play: async () => {},
    listenerTypes: () => [...listeners.values()]
  };
}

// Un hls.js finto: conta le istanze vive; loadHls si risolve a comando.
function fakeHls() {
  const alive = new Set();
  class Hls {
    static Events = { ERROR: 'error', AUDIO_TRACKS_UPDATED: 'audioTracksUpdated' };
    static isSupported() { return true; }
    constructor() { this.audioTracks = []; this.audioTrack = -1; this.handlers = {}; alive.add(this); }
    on(e, fn) { this.handlers[e] = fn; }
    loadSource(url) { this.url = url; }
    attachMedia() {}
    destroy() { alive.delete(this); }
  }
  const pending = [];
  const loadHls = () => new Promise((resolve) => pending.push(() => resolve(Hls)));
  return { alive, loadHls, resolveAll: () => pending.splice(0).forEach((r) => r()) };
}

async function attachFake(opts = {}) {
  globalThis.fetch = async () => ({ ok: true, json: async () => INFO });
  const video = fakeVideo();
  const h = fakeHls();
  const player = await attachVideo(video, { infoUrl: 'http://h/stream/v/info.json', directUrl: 'http://h/files/v.mp4', loadHls: h.loadHls, ...opts });
  return { video, h, player };
}
const tick = () => new Promise((r) => setTimeout(r, 0));

test('due cambi sovrapposti: un solo hls.js vivo, quello dell\'ultimo', async () => {
  const { h, player } = await attachFake();
  assert.equal(player.mode, 'direct');
  const a = player.setAudioTrack('it');   // dal file al master: aspetta loadHls
  const b = player.setQuality('720p');    // intanto un'altra richiesta
  await tick();
  h.resolveAll();
  await Promise.all([a, b]);
  assert.equal(h.alive.size, 1);
  assert.equal([...h.alive][0].url, 'http://h/stream/v/master-720p.m3u8');
  assert.equal(player.quality, '720p');
});

test('lingua e subito ritorno all\'originale: resta il file, nessun hls.js', async () => {
  const { video, h, player } = await attachFake();
  const a = player.setAudioTrack('it');
  const b = player.setAudioTrack('orig'); // torna al file subito, senza loadHls
  await tick();
  h.resolveAll();
  await Promise.all([a, b]);
  assert.equal(h.alive.size, 0);
  assert.equal(player.mode, 'direct');
  assert.equal(video.src, 'http://h/files/v.mp4');
  assert.equal(player.audioTrack, 'orig');
});

test('lingua che il player non elenca: si torna alla precedente senza avvisare', async () => {
  const seen = [];
  const { h, player } = await attachFake({ onAudioTrackChange: (id) => seen.push(id) });
  const q = player.setQuality('720p');
  await tick();
  h.resolveAll();
  await q;
  const hls = [...h.alive][0];
  hls.audioTracks = [{ name: 'Originale', lang: 'en' }, { name: 'Altro', lang: 'de' }, { name: 'Altro2', lang: 'fr' }];
  hls.handlers.audioTracksUpdated();
  const warn = console.warn;
  const warned = [];
  console.warn = (m) => warned.push(m);
  try { await player.setAudioTrack('it'); } finally { console.warn = warn; }
  assert.equal(player.audioTrack, 'orig');
  assert.equal(hls.audioTrack, 0); // resta sull'originale scelta all'annuncio delle tracce
  assert.deepEqual(seen, []);
  assert.equal(warned.length, 1);
});
