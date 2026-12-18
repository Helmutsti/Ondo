import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { applyTrackScan, trackFilesOf } from '../src/tracks/trackService.js';
import { cleanupFailedDownloadArtifacts, findDownloadedFiles } from '../src/ytdlp/ytdlpWrapper.js';

function lib(files) {
  const videosDir = mkdtempSync(path.join(tmpdir(), 'ondo-life-'));
  const thumbnailsDir = path.join(videosDir, '_thumbs');
  for (const f of files) {
    mkdirSync(path.dirname(path.join(videosDir, f)), { recursive: true });
    writeFileSync(path.join(videosDir, f), 'x');
  }
  return { videosDir, thumbnailsDir };
}

test('reconcile rileva tracce aggiunte a mano e tiene label/auto', () => {
  const { videosDir } = lib(['Ch/X [id].mp4', 'Ch/X [id].it.vtt', 'Ch/X [id].en.vtt', 'Ch/X [id].it.m4a']);
  const video = {
    download: 'downloaded',
    video: { localPath: 'Ch/X [id].mp4' },
    tracks: { audio: [], subtitles: [{ lang: 'it', auto: true, label: 'Italiano (automatici)' }] }
  };
  assert.equal(applyTrackScan(video, videosDir), true);
  const it = video.tracks.subtitles.find((s) => s.lang === 'it');
  const en = video.tracks.subtitles.find((s) => s.lang === 'en');
  assert.equal(it.auto, true);
  assert.equal(it.label, 'Italiano (automatici)');
  assert.equal(en.auto, false);
  assert.equal(video.tracks.audio[0].file, 'Ch/X [id].it.m4a');
  assert.equal(applyTrackScan(video, videosDir), false, 'idempotente');
  assert.equal(trackFilesOf(video).length, 3);
});

test('video non scaricato: tracce intatte; riscaricato, auto resta', () => {
  const { videosDir } = lib(['Ch/X [id].it.vtt']);
  const tracks = { audio: [], subtitles: [{ lang: 'it', file: 'Ch/X [id].it.vtt', auto: true, label: 'Italiano (automatici)' }] };
  const video = { download: 'none', video: { localPath: null }, tracks: structuredClone(tracks) };
  assert.equal(applyTrackScan(video, videosDir), false);
  assert.deepEqual(video.tracks, tracks);
  video.download = 'downloaded';
  video.video.localPath = 'Ch/X [id].mp4';
  applyTrackScan(video, videosDir);
  assert.equal(video.tracks.subtitles[0].auto, true);
  assert.equal(video.tracks.subtitles[0].label, 'Italiano (automatici)');
});

test('scheda senza tracks e nessuna traccia su disco: non risulta cambiata', () => {
  const { videosDir } = lib(['Ch/X [id].mp4']);
  const video = { download: 'downloaded', video: { localPath: 'Ch/X [id].mp4' } };
  assert.equal(applyTrackScan(video, videosDir), false);
  assert.equal(video.tracks, undefined);
});

test('cleanup di un download fallito non tocca le tracce', () => {
  const paths = lib(['X [id].info.json', 'X [id].it.m4a', 'X [id].it.vtt']);
  cleanupFailedDownloadArtifacts(paths, 'id');
  assert.ok(existsSync(path.join(paths.videosDir, 'X [id].it.m4a')));
  assert.ok(existsSync(path.join(paths.videosDir, 'X [id].it.vtt')));
  assert.ok(!existsSync(path.join(paths.videosDir, 'X [id].info.json')));
});

test('findDownloadedFiles non scambia una traccia per il video', () => {
  const paths = lib(['X [id].it.m4a', 'X [id].info.json']);
  const r = findDownloadedFiles(paths, 'id');
  assert.equal(r.videoFile, null);
  assert.equal(r.infoFile, 'X [id].info.json');
});

test('cartella illeggibile (ENOENT transitorio): le tracce in catalogo restano', () => {
  const { videosDir } = lib([]);
  const tracks = { audio: [], subtitles: [{ lang: 'it', file: 'Ch/X [id].it.vtt', auto: true, label: 'Italiano (automatici)' }] };
  const video = { download: 'downloaded', video: { localPath: 'Ch/X [id].mp4' }, tracks: structuredClone(tracks) };
  assert.equal(applyTrackScan(video, videosDir), false);
  assert.deepEqual(video.tracks, tracks);
});

test('findDownloadedFiles ignora un temporaneo di traccia rimasto dopo un kill', () => {
  const paths = lib(['X [id].it.__tmp.webm', 'X [id].mp4', 'X [id].info.json']);
  assert.equal(findDownloadedFiles(paths, 'id').videoFile, 'X [id].mp4');
  const solo = lib(['X [id].it.__tmp.webm']);
  assert.equal(findDownloadedFiles(solo, 'id').videoFile, null);
});

test('cleanup di un download fallito toglie i temporanei delle tracce', () => {
  const paths = lib(['X [id].it.__tmp.webm', 'X [id].it.__tmp.m4a.part', 'X [id].it.vtt', 'X [id].webm.part']);
  cleanupFailedDownloadArtifacts(paths, 'id');
  assert.ok(!existsSync(path.join(paths.videosDir, 'X [id].it.__tmp.webm')));
  assert.ok(!existsSync(path.join(paths.videosDir, 'X [id].it.__tmp.m4a.part')));
  assert.ok(existsSync(path.join(paths.videosDir, 'X [id].it.vtt')));
  assert.ok(existsSync(path.join(paths.videosDir, 'X [id].webm.part')));
});

let core;
let dir;
before(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'ondo-life-lib-'));
  const { initLibrary, setLibraryOverride } = await import('../src/library.js');
  initLibrary(dir);
  setLibraryOverride(dir);
  core = {
    ...(await import('../src/tracks/trackService.js')),
    ...(await import('../src/catalog/catalogStore.js')),
    ...(await import('../src/services/libraryService.js'))
  };
});

async function seed(rel = 'Ch/T [v1].mp4') {
  const videosDir = path.join(dir, 'videos');
  const files = [rel, rel.replace('.mp4', '.it.m4a'), rel.replace('.mp4', '.it.vtt')];
  for (const f of files) {
    mkdirSync(path.dirname(path.join(videosDir, f)), { recursive: true });
    writeFileSync(path.join(videosDir, f), 'x');
  }
  await core.updateCatalog((cat) => {
    cat.videos.v1 = {
      id: 'v1', download: 'downloaded', presence: 'present', sources: [],
      channel: { id: 'c', name: 'Ch' }, title: 'T',
      video: { localPath: rel },
      tracks: {
        audio: [{ lang: 'it', file: files[1], label: 'Italiano', codec: 'aac' }],
        subtitles: [{ lang: 'it', file: files[2], label: 'Italiano', auto: false }]
      }
    };
  });
  return { videosDir, files };
}

test('removeTrack esclude la lingua per il futuro', async () => {
  const { videosDir, files } = await seed();
  const v = await core.removeTrack('v1', 'audio', 'it');
  assert.deepEqual(v.tracksExcluded.audio, ['it']);
  assert.deepEqual(v.tracks.audio, []);
  assert.equal(v.tracks.subtitles.length, 1);
  assert.ok(!existsSync(path.join(videosDir, files[1])));
  await assert.rejects(() => core.removeTrack('v1', 'audio', 'it'), /non ha una traccia/);
  await assert.rejects(() => core.removeTrack('zz', 'audio', 'it'), /non trovato/);
  await assert.rejects(() => core.removeTrack('v1', 'video', 'it'), /non valido/);
});

test('deleteVideoFile tiene le tracce, removeVideoFromLibrary le cancella', async () => {
  const { videosDir, files } = await seed();
  const v = await core.deleteVideoFile('v1');
  assert.equal(v.download, 'none');
  assert.equal(v.tracks.audio.length, 1);
  assert.ok(existsSync(path.join(videosDir, files[1])));
  await core.updateCatalog((cat) => { cat.videos.v1.download = 'downloaded'; cat.videos.v1.video.localPath = files[0]; });
  // una traccia aggiunta a mano, che il catalogo non conosce
  const manual = files[0].replace('.mp4', '.en.vtt');
  writeFileSync(path.join(videosDir, manual), 'x');
  await core.removeVideoFromLibrary('v1', { deleteFiles: true });
  assert.ok(!existsSync(path.join(videosDir, manual)));
  assert.ok(!existsSync(path.join(videosDir, files[1])));
  assert.ok(!existsSync(path.join(videosDir, files[2])));
});

test('reorganizeLibrary sposta le tracce col video', async () => {
  const { videosDir } = await seed('T [v1].mp4'); // layout piatto, da riorganizzare
  const r = await core.reorganizeLibrary();
  assert.equal(r.moved, 1);
  const cat = await core.readCatalog();
  const v = cat.videos.v1;
  assert.ok(existsSync(path.join(videosDir, v.video.localPath)));
  assert.ok(v.video.localPath.includes('/'));
  const trackFiles = trackFilesOf(v);
  assert.equal(trackFiles.length, 2);
  for (const f of trackFiles) {
    assert.ok(f.startsWith(v.video.localPath.slice(0, -4)), f);
    assert.ok(existsSync(path.join(videosDir, f)), f);
  }
  assert.ok(!existsSync(path.join(videosDir, 'T [v1].it.m4a')));
});
