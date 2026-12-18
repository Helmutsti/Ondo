import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanAutoVtt } from '../src/tracks/vtt.js';

test('cleanAutoVtt toglie righe ripetute e tag di tempo', () => {
  const raw = 'WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nciao<00:00:01.500><c> a</c>\n\n00:00:02.000 --> 00:00:03.000\nciao a\ntutti\n';
  assert.equal(cleanAutoVtt(raw), 'WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nciao a\n\n00:00:02.000 --> 00:00:03.000\ntutti\n');
});

test('cleanAutoVtt scarta i cue rimasti vuoti e conserva le intestazioni', () => {
  const raw = 'WEBVTT\nKind: captions\nLanguage: it\n\n00:00:01.000 --> 00:00:02.000\nciao\n\n00:00:02.000 --> 00:00:03.000\nciao\n\n00:00:03.000 --> 00:00:04.000\nmondo\n';
  assert.equal(cleanAutoVtt(raw),
    'WEBVTT\nKind: captions\nLanguage: it\n\n00:00:01.000 --> 00:00:02.000\nciao\n\n00:00:03.000 --> 00:00:04.000\nmondo\n');
});
