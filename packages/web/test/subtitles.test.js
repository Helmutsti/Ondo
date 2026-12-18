import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pickSubtitleLang } from '../src/lib/subtitles.js';

const subs = [
  { lang: 'it', label: 'Italiano', auto: false, url: '/media/videos/a.it.vtt' },
  { lang: 'en', label: 'English', auto: true, url: '/media/videos/a.en.vtt' }
];

test('senza preferenza i sottotitoli restano spenti', () => {
  assert.equal(pickSubtitleLang(subs, null), null);
});

test('la lingua preferita si accende se il video la ha', () => {
  assert.equal(pickSubtitleLang(subs, 'en'), 'en');
});

test('lingua preferita assente: spenti, niente ripiego su un\'altra', () => {
  assert.equal(pickSubtitleLang(subs, 'fr'), null);
});

test('video senza sottotitoli (o elenco mancante): spenti', () => {
  assert.equal(pickSubtitleLang([], 'it'), null);
  assert.equal(pickSubtitleLang(undefined, 'it'), null);
});
