import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

let core;
before(async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'ondo-pending-'));
  const { initLibrary, setLibraryOverride } = await import('../src/library.js');
  initLibrary(dir);
  setLibraryOverride(dir);
  core = {
    ...(await import('../src/catalog/catalogStore.js')),
    ...(await import('../src/jobs/jobs/downloadPending.js'))
  };
});

test('stop durante le tracce: il video resta scaricato e il lotto si ferma', async () => {
  await core.updateCatalog((cat) => {
    for (const id of ['a1', 'a2']) {
      cat.videos[id] = {
        id, download: 'none', presence: 'present', sources: [], title: id,
        channel: { id: 'c', name: 'Ch' }, webpageUrl: `https://www.youtube.com/watch?v=${id}`
      };
    }
  });
  const ctrl = new AbortController();
  const calls = [];
  // come downloadVideo quando lo stop arriva nel passo delle tracce: il video
  // è finito e la funzione ritorna normalmente
  const download = async (id) => {
    calls.push(id);
    ctrl.abort();
    return {};
  };
  const res = await core.downloadPendingJob({ videoIds: ['a1', 'a2'] },
    { log: () => {}, progress: () => {}, signal: ctrl.signal }, { download });
  assert.deepEqual(calls, ['a1']);
  assert.equal(res.downloaded, 1);
  assert.equal(res.failed, 0);
  const cat = await core.readCatalog();
  assert.equal(cat.videos.a1.download, 'downloaded');
  assert.equal(cat.videos.a2.download, 'none');
});
