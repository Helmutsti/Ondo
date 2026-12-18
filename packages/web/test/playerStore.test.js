import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setCurrent, getPlayerState } from '../src/lib/playerStore.js';

test('il video corrente porta la chiave delle lingue audio', () => {
  setCurrent({ id: 'v', videoUrl: '/v.mp4', tracks: { audio: [{ lang: 'it' }, { lang: 'de' }], subtitles: [] } });
  assert.equal(getPlayerState().current.audioKey, 'it|de');
  setCurrent({ id: 'v', videoUrl: '/v.mp4' });
  assert.equal(getPlayerState().current.audioKey, '');
});
