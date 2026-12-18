import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { trackRelPath, isTrackFile, scanTracks, mergeTrackInfo } from '../src/tracks/sidecars.js';

function tmp(files) {
  const dir = mkdtempSync(join(tmpdir(), 'ondo-tracks-'));
  for (const f of files) {
    mkdirSync(join(dir, f, '..'), { recursive: true });
    writeFileSync(join(dir, f), '');
  }
  return dir;
}

test('trackRelPath con parentesi e spazi', () => {
  assert.equal(trackRelPath('Ch/Tit [x] #1 [abc].mp4', 'it', 'vtt'), 'Ch/Tit [x] #1 [abc].it.vtt');
  assert.equal(trackRelPath('Ch/Titolo [id].mp4', 'it', 'm4a'), 'Ch/Titolo [id].it.m4a');
});

test('isTrackFile', () => {
  assert.equal(isTrackFile('A [id].it.m4a'), true);
  assert.equal(isTrackFile('A [id].EN.vtt'), true);
  assert.equal(isTrackFile('A [id].it.webm'), false);
  assert.equal(isTrackFile('A [id].mp4'), false);
});

test('scanTracks trova solo le tracce di quel video', () => {
  const dir = tmp(['A [id1].mp4', 'A [id1].it.m4a', 'A [id1].en.vtt', 'A [id1].info.json',
    'A [id1].it.webm', '._A [id1].it.m4a', 'B [id2].it.m4a']);
  try {
    assert.deepEqual(scanTracks(dir, 'A [id1].mp4'), {
      audio: [{ lang: 'it', file: 'A [id1].it.m4a' }],
      subtitles: [{ lang: 'en', file: 'A [id1].en.vtt' }]
    });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('scanTracks con cartella del creator, ordinato per lingua', () => {
  const dir = tmp(['Ch/A [id].mp4', 'Ch/A [id].it.opus', 'Ch/A [id].en.m4a']);
  try {
    assert.deepEqual(scanTracks(dir, 'Ch/A [id].mp4').audio, [
      { lang: 'en', file: 'Ch/A [id].en.m4a' },
      { lang: 'it', file: 'Ch/A [id].it.opus' }
    ]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('scanTracks con cartella illeggibile', () => {
  assert.equal(scanTracks('/non/esiste', 'X/A [id].mp4'), null);
});

test('mergeTrackInfo: label, codec e auto da previous', () => {
  const scan = {
    audio: [{ lang: 'it', file: 'A.it.m4a' }, { lang: 'en', file: 'A.en.opus' }],
    subtitles: [{ lang: 'it', file: 'A.it.vtt' }, { lang: 'en', file: 'A.en.vtt' }]
  };
  const previous = { subtitles: [{ lang: 'en', file: 'A.en.vtt', auto: true }] };
  assert.deepEqual(mergeTrackInfo(scan, previous), {
    audio: [
      { lang: 'it', file: 'A.it.m4a', label: 'Italiano', codec: 'aac' },
      { lang: 'en', file: 'A.en.opus', label: 'Inglese', codec: 'opus' }
    ],
    subtitles: [
      { lang: 'it', file: 'A.it.vtt', label: 'Italiano', auto: false },
      { lang: 'en', file: 'A.en.vtt', label: 'Inglese (automatici)', auto: true }
    ]
  });
  assert.equal(mergeTrackInfo(scan).subtitles[1].auto, false);
});

test('scanTracks: cartella illeggibile → null, distinto da «nessuna traccia»', () => {
  const dir = tmp(['A [id1].mp4']);
  try {
    assert.equal(scanTracks(dir, 'Sparita/A [id1].mp4'), null);
    assert.deepEqual(scanTracks(dir, 'A [id1].mp4'), { audio: [], subtitles: [] });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
