import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { availableAudio, availableSubtitles, pickSubtitle, originalAudioLang } from '../src/tracks/available.js';

const info = JSON.parse(readFileSync(new URL('./fixtures/info-multiaudio.json', import.meta.url)));

test('audio: originale per prima, DRC esclusi, codice esatto', () => {
  const a = availableAudio(info);
  assert.deepEqual(a[0], { lang: 'en', code: 'en-US', label: 'Inglese', original: true });
  assert.ok(a.some((t) => t.lang === 'it' && t.code === 'it' && !t.original));
  assert.equal(a.filter((t) => t.lang === 'en').length, 1);
});

test('sottotitoli: creator prima degli automatici', () => {
  const withCreator = { ...info, subtitles: { 'it-IT': [{ ext: 'vtt' }] } };
  assert.deepEqual(pickSubtitle(withCreator, 'it'), { code: 'it-IT', auto: false });
  assert.deepEqual(pickSubtitle(info, 'it'), { code: 'it', auto: true });
});

test('sottotitoli nella lingua originale: la trascrizione -orig', () => {
  assert.deepEqual(pickSubtitle(info, 'en'), { code: 'en-orig', auto: true });
});

test('nessuna lingua disponibile → null, nessun errore', () => {
  assert.equal(pickSubtitle(info, 'ja'), null);
  assert.deepEqual(availableAudio({ formats: [] }), []);
  assert.deepEqual(availableSubtitles({}), []);
});

test('video a traccia singola: solo l\'originale', () => {
  const single = { language: 'it', formats: [{ format_id: '140', acodec: 'mp4a', vcodec: 'none', ext: 'm4a' }] };
  assert.deepEqual(availableAudio(single), [{ lang: 'it', code: null, label: 'Italiano', original: true }]);
});

test('lingua originale e elenco sottotitoli', () => {
  assert.equal(originalAudioLang(info), 'en');
  assert.equal(originalAudioLang({ language: 'it-IT', formats: [] }), 'it');
  const withCreator = { ...info, subtitles: { de: [{ ext: 'vtt' }], live_chat: [{ ext: 'json' }] } };
  const subs = availableSubtitles(withCreator);
  assert.deepEqual(subs[0], { lang: 'de', label: 'Tedesco', auto: false });
  assert.deepEqual(subs.map((s) => s.lang), ['de', 'en', 'it']);
});

test('sottotitoli automatici con varianti: la prima per lingua principale', () => {
  const zh = { language: 'en', formats: [], automatic_captions: { 'zh-Hans': [{ ext: 'vtt' }], 'zh-Hant': [{ ext: 'vtt' }] } };
  assert.deepEqual(pickSubtitle(zh, 'zh'), { code: 'zh-Hans', auto: true });
  assert.ok(availableSubtitles(zh).some((s) => s.lang === 'zh'));
});
