// Tracce audio alternative (file a parte accanto al video, es. "Titolo [id].it.m4a"):
// il master HLS dichiara un gruppo audio e il player cambia lingua senza
// ricaricare. Senza tracce extra l'output deve restare quello di sempre.
//
//   npm test        (serve ffmpeg con libx264 e aac nel PATH)

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createVodStream } from '../src/server/index.js';
import { masterPlaylist } from '../src/server/playlists.js';

const R = [
  { name: '360p', width: 640, height: 360, videoBitrate: 900_000, audioBitrate: 96_000 },
  { name: '720p', width: 1280, height: 720, videoBitrate: 3_000_000, audioBitrate: 128_000 }
];

test('master senza tracce extra identico a prima', () => {
  assert.equal(masterPlaylist(R, { hasAudio: true, fps: 30 }), masterPlaylist(R, { hasAudio: true, fps: 30, audioTracks: [] }));
});

test('master con tracce: gruppo audio e varianti senza audio', () => {
  const m = masterPlaylist(R, { hasAudio: true, fps: 30, audioTracks: [
    { id: 'orig', lang: 'en', label: 'Originale', default: true },
    { id: 'it', lang: 'it', label: 'Italiano', default: false }] });
  assert.match(m, /TYPE=AUDIO,GROUP-ID="aud",NAME="Originale",LANGUAGE="en",DEFAULT=YES,AUTOSELECT=YES,URI="a-orig\/index.m3u8"/);
  assert.match(m, /TYPE=AUDIO,GROUP-ID="aud",NAME="Italiano",LANGUAGE="it",DEFAULT=NO,AUTOSELECT=YES,URI="a-it\/index.m3u8"/);
  assert.match(m, /AUDIO="aud"/);
  assert.match(m, /CODECS="avc1\.640028,mp4a\.40\.2"/);
  assert.match(m, /360p-v\/index.m3u8/);
  assert.doesNotMatch(m, /^360p\/index.m3u8$/m);
});

test('master con tracce: senza lingua niente LANGUAGE', () => {
  const m = masterPlaylist(R, { hasAudio: true, fps: 30, audioTracks: [
    { id: 'orig', lang: null, label: 'Originale', default: true },
    { id: 'it', lang: 'it', label: 'Italiano', default: false }] });
  assert.match(m, /NAME="Originale",DEFAULT=YES,/);
});

// ── Con ffmpeg vero ───────────────────────────────────────────────────────────

const work = mkdtempSync(path.join(os.tmpdir(), 'vod-stream-tracce-'));
const SECONDS = 12;
const files = {
  video: path.join(work, 'Titolo [abc].mp4'),
  it: path.join(work, 'Titolo [abc].it.m4a')
};
// Cosa restituisce resolveTracks per ogni id di prova.
const tracksById = {
  video: () => [{ id: 'it', lang: 'it', label: 'Italiano', file: files.it }],
  plain: () => [],
  broken: () => { throw new Error('catalogo illeggibile'); },
  missing: () => [{ id: 'fr', lang: 'fr', label: 'Français', file: path.join(work, 'non-esiste.fr.m4a') }]
};
let server;
let base;
let vod;
const logs = [];

async function get(p) {
  const res = await fetch(base + p);
  const body = Buffer.from(await res.arrayBuffer());
  return { status: res.status, type: res.headers.get('content-type'), body };
}

let probeN = 0;
function streamsOf(buf) {
  const f = path.join(work, `probe-${probeN++}.ts`);
  writeFileSync(f, buf);
  const out = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type,codec_name,start_time', '-of', 'json', f]);
  return JSON.parse(out).streams;
}

before(() => {
  execFileSync('ffmpeg', [
    '-v', 'error', '-y',
    '-f', 'lavfi', '-i', `testsrc2=size=640x360:rate=30:duration=${SECONDS}`,
    '-f', 'lavfi', '-i', `sine=frequency=440:duration=${SECONDS}`,
    '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '60', '-c:a', 'aac',
    '-metadata:s:a:0', 'language=eng', files.video
  ]);
  execFileSync('ffmpeg', [
    '-v', 'error', '-y', // Più corta del video: l'ultimo segmento deve esserci lo stesso.
    '-f', 'lavfi', '-i', `sine=frequency=880:duration=${SECONDS - 5}`, '-c:a', 'aac', files.it
  ]);
  const resolveFile = async (id) => (id in tracksById ? files.video : null);
  vod = createVodStream({
    resolveFile,
    resolveTracks: async (id) => tracksById[id]?.() ?? [],
    cacheDir: path.join(work, 'cache'),
    log: (m) => logs.push(m)
  });
  server = http.createServer((req, res) => vod.handler(req, res));
  return new Promise((r) => server.listen(0, '127.0.0.1', () => {
    base = `http://127.0.0.1:${server.address().port}`;
    r();
  }));
});

after(() => {
  vod.close();
  server.close();
  rmSync(work, { recursive: true, force: true });
});

test('info.json elenca le tracce audio: prima l\'originale con la sua lingua', async () => {
  const info = JSON.parse((await get('/video/info.json')).body);
  assert.deepEqual(info.audioTracks, [
    { id: 'orig', lang: 'en', label: 'Originale', default: true },
    { id: 'it', lang: 'it', label: 'Italiano', default: false }
  ]);
});

test('master con il gruppo audio; master-<qualità> con una sola variante', async () => {
  const m = (await get('/video/master.m3u8')).body.toString();
  assert.match(m, /URI="a-orig\/index.m3u8"/);
  assert.match(m, /URI="a-it\/index.m3u8"/);
  assert.equal(m.split('\n').find((l) => l.endsWith('index.m3u8') && !l.startsWith('#')), '360p-v/index.m3u8');
  const one = await get('/video/master-360p.m3u8');
  assert.equal(one.status, 200);
  assert.equal(one.type, 'application/vnd.apple.mpegurl');
  const text = one.body.toString();
  assert.equal((text.match(/#EXT-X-STREAM-INF/g) ?? []).length, 1);
  assert.match(text, /AUDIO="aud"/);
  assert.match(text, /URI="a-it\/index.m3u8"/);
  assert.equal((await get('/video/master-4320p.m3u8')).status, 404);
});

test('segmento audio da traccia esterna: solo AAC, sulla stessa griglia', async () => {
  const pl = (await get('/video/a-it/index.m3u8')).body.toString();
  assert.match(pl, /#EXT-X-PLAYLIST-TYPE:VOD/);
  const s0 = await get('/video/a-it/0.ts');
  assert.equal(s0.status, 200);
  assert.equal(s0.type, 'video/mp2t');
  const st0 = streamsOf(s0.body);
  assert.deepEqual(st0.map((s) => s.codec_type), ['audio']);
  assert.equal(st0[0].codec_name, 'aac');
  const st2 = streamsOf((await get('/video/a-it/2.ts')).body);
  const d = Number(st2[0].start_time) - Number(st0[0].start_time);
  assert.ok(Math.abs(d - 8) < 0.05, `start_time 0=${st0[0].start_time} 2=${st2[0].start_time}`);
});

test('ultimo segmento della traccia esterna: c\'è anche se la traccia finisce prima', async () => {
  // 12 s → segmenti 0, 1, 2; la traccia (7 s) non arriva al 2.
  const last = await get('/video/a-it/2.ts');
  assert.equal(last.status, 200);
  assert.deepEqual(streamsOf(last.body).map((s) => s.codec_type), ['audio']);
});

test('audio originale nel gruppo e video senza audio', async () => {
  const a = streamsOf((await get('/video/a-orig/0.ts')).body);
  assert.deepEqual(a.map((s) => s.codec_type), ['audio']);
  const v = await get('/video/360p-v/0.ts');
  assert.equal(v.status, 200);
  const vs = streamsOf(v.body);
  assert.deepEqual(vs.map((s) => s.codec_type), ['video']);
  assert.equal(vs[0].codec_name, 'h264');
  // L'audio di un'altra lingua e il video senza audio partono insieme.
  const a1 = streamsOf((await get('/video/a-it/1.ts')).body)[0];
  const v1 = streamsOf((await get('/video/360p-v/1.ts')).body)[0];
  assert.ok(Math.abs(Number(a1.start_time) - Number(v1.start_time)) < 0.05, `audio=${a1.start_time} video=${v1.start_time}`);
  assert.equal((await get('/video/a-xx/0.ts')).status, 404);
});

test('senza tracce extra: nessun gruppo, master identico', async () => {
  const info = JSON.parse((await get('/plain/info.json')).body);
  assert.deepEqual(info.audioTracks, []);
  const m = (await get('/plain/master.m3u8')).body.toString();
  assert.equal(m, (await get('/video/master.m3u8')).body.toString().split('\n')
    .filter((l) => !l.startsWith('#EXT-X-MEDIA'))
    .join('\n').replace(/,AUDIO="aud"/g, '').replace(/-v\/index/g, '/index'));
  // Le rotte delle tracce restano servite anche senza extra (vedi il test sotto).
  assert.equal((await get('/plain/360p-v/index.m3u8')).status, 200);
  assert.equal((await get('/plain/a-orig/index.m3u8')).status, 200);
  const one = (await get('/plain/master-360p.m3u8')).body.toString();
  assert.equal((one.match(/#EXT-X-STREAM-INF/g) ?? []).length, 1);
  assert.doesNotMatch(one, /EXT-X-MEDIA/);
});

test('tracce tolte a video aperto: gli URL già nella sessione HLS restano validi', async () => {
  let extra = true;
  tracksById.changing = () => (extra ? [{ id: 'it', lang: 'it', label: 'Italiano', file: files.it }] : []);
  assert.match((await get('/changing/master.m3u8')).body.toString(), /EXT-X-MEDIA/);
  extra = false;
  assert.doesNotMatch((await get('/changing/master.m3u8')).body.toString(), /EXT-X-MEDIA/);
  assert.equal((await get('/changing/360p-v/0.ts')).status, 200);
  assert.equal((await get('/changing/a-orig/0.ts')).status, 200);
  assert.equal((await get('/changing/master-360p.m3u8')).status, 200);
  assert.equal((await get('/changing/a-it/0.ts')).status, 404);
});

test('senza resolveTracks le rotte delle tracce non esistono', async () => {
  const bare = createVodStream({ resolveFile: async () => files.video, cacheDir: path.join(work, 'cache-bare') });
  const srv = http.createServer((req, res) => bare.handler(req, res));
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const at = `http://127.0.0.1:${srv.address().port}`;
  try {
    for (const p of ['/x/360p-v/index.m3u8', '/x/a-orig/index.m3u8', '/x/master-360p.m3u8']) {
      assert.equal((await fetch(at + p)).status, 404, p);
    }
  } finally {
    bare.close();
    srv.close();
  }
});

test('resolveTracks che fallisce o traccia mancante: si riproduce l\'originale', async () => {
  for (const id of ['broken', 'missing']) {
    const info = await get(`/${id}/info.json`);
    assert.equal(info.status, 200);
    assert.deepEqual(JSON.parse(info.body).audioTracks, []);
    assert.doesNotMatch((await get(`/${id}/master.m3u8`)).body.toString(), /EXT-X-MEDIA/);
  }
  assert.ok(logs.some((l) => l.includes('catalogo illeggibile')));
});
