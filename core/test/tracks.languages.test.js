import { test } from 'node:test';
import assert from 'node:assert/strict';
import { primaryLang, languageLabel, parseLanguages, LANGUAGE_CHOICES } from '../src/tracks/languages.js';

test('primaryLang riduce al codice principale', () => {
  assert.equal(primaryLang('it-IT'), 'it');
  assert.equal(primaryLang('zh-Hans'), 'zh');
  assert.equal(primaryLang('en-orig'), 'en');
  assert.equal(primaryLang(null), null);
});

test('languageLabel in italiano', () => {
  assert.equal(languageLabel('it'), 'Italiano');
  assert.equal(languageLabel('en'), 'Inglese');
  assert.equal(languageLabel('???'), '???');
});

test('parseLanguages scarta voci non valide e duplicati', () => {
  assert.deepEqual(parseLanguages([
    { code: 'it', audio: true, subtitles: 1 }, { code: 'IT-it', audio: false },
    { code: '???' }, 'en', null
  ]), [{ code: 'it', audio: true, subtitles: true }]);
  assert.deepEqual(parseLanguages(undefined), []);
});

test('LANGUAGE_CHOICES contiene solo codici validi', () => {
  assert.equal(LANGUAGE_CHOICES.length, 19);
  assert.ok(LANGUAGE_CHOICES.every((c) => /^[a-z]{2,3}$/.test(c)));
});
