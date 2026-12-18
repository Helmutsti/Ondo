# Tracce audio e sottotitoli in altre lingue — piano di implementazione

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ondo scarica, accanto al video, tracce audio e sottotitoli nelle lingue scelte (in automatico o a mano per singolo video) e il player web le fa ascoltare e vedere.

**Architecture:** Le tracce sono file affiancati al video (`<base>.<lingua>.m4a|opus|vtt`), mai fusi nel video. Il core le scarica con yt-dlp dopo il download principale (o con un job dedicato), il catalogo le rileva dal disco. vod-stream espone l'audio extra come gruppo audio HLS; il client cambia lingua via hls.js / Safari, i sottotitoli sono `<track>` nativi.

**Tech Stack:** Node ≥22 ESM, `node:test`, yt-dlp, ffmpeg/ffprobe, Express, React (Vite), hls.js.

**Spec:** `docs/superpowers/specs/2026-12-18-tracce-lingue-design.md`

## Global Constraints

- Tutto il testo per l'utente, i commenti e i messaggi di log in **italiano**, nello stile dei commenti esistenti (spiegano il *perché*).
- Il file video originale **non si modifica mai**.
- Estensioni delle tracce: audio solo `.m4a` o `.opus` (mai `.webm`), sottotitoli solo `.vtt`. Nome: `<base del video>.<lingua>.<ext>`, `<lingua>` = codice principale minuscolo (`it`, `en`, `zh`).
- Una traccia mancante o fallita **non fa mai fallire** il download del video: avviso nel log (`⚠ …`). Solo l'interruzione manuale (`signal.aborted`) si propaga.
- Impostazione in `config/<app>.json` → `languages: [{ code, audio, subtitles }]`, default `[]`.
- Selettore audio: `ba[language=<codice>][format_id!*=drc][ext=m4a]` poi `ba[language=<codice>][format_id!*=drc]` (estratto in opus senza ricodifica).
- Sottotitoli: prima `subtitles` (creator), poi `automatic_captions`; yt-dlp riceve il codice esatto e **un solo** tra `--write-subs` / `--write-auto-subs`, `--skip-download --sub-format vtt`.
- Il disco fa fede per `tracks`; il catalogo conserva solo `label` e `auto`.
- Tracce tolte dall'utente → `video.tracksExcluded = { audio: [], subtitles: [] }`, rispettato dal passaggio automatico; aggiungerle a mano le toglie dall'elenco.
- vod-stream resta senza dipendenze npm; senza tracce extra il suo output resta **identico** a oggi.
- Mentre è attiva una lingua audio non originale, il menu qualità non offre «Originale».

## Review Focus

1. **Video senza doppiaggi né sottotitoli** (il caso più comune): nessun errore, nessun avviso rumoroso, nessun menu lingua nel player. → test in Task 2 e Task 7.
2. **Lingua scelta = lingua originale** (es. `en` su un video inglese `en-US`): l'audio si salta, i sottotitoli sì (trascrizione `en-orig`/`en`). → test in Task 2.
3. **Titoli con caratteri speciali** (`[`, `]`, spazi, accenti, `#`, `?`): la traccia si chiama come il video e l'URL del `.vtt` è codificato per segmento. → test in Task 3 e Task 6.
4. **«Elimina e ri-scarica»**: tracce conservate, non riscaricate, lingue escluse rispettate; un download fallito non cancella le tracce. → test in Task 5.
5. **Interruzione a metà di una traccia**: niente file `.part`/temporanei di tracce lasciati accanto al video. → test in Task 4.

---

### Task 1: Lingue e impostazione «languages»

**Files:**
- Create: `core/src/tracks/languages.js`
- Modify: `core/src/appConfig.js` (DEFAULT_APP_CONFIG: `languages: []`)
- Modify: `core/src/index.js` (export)
- Test: `core/test/tracks.languages.test.js`

**Interfaces:**
- Produces:
  - `LANGUAGE_CHOICES: string[]` = `['it','en','es','fr','de','pt','ja','ko','zh','ru','ar','hi','pl','tr','nl','id','vi','th','uk']`
  - `primaryLang(code: string|null): string|null` — `'it-IT'→'it'`, `'zh-Hans'→'zh'`, `'en-orig'→'en'`, minuscolo.
  - `languageLabel(lang: string): string` — `Intl.DisplayNames(['it'], {type:'language'})`, prima lettera maiuscola; codice sconosciuto → il codice stesso.
  - `parseLanguages(raw): Array<{code:string,audio:boolean,subtitles:boolean}>` — scarta voci non valide (codice non `^[a-z]{2,3}$` dopo `primaryLang`) e duplicati (vince la prima); `audio`/`subtitles` coerciti a booleano.
  - `getLanguages()`, `setLanguages(list)` (scrive via `updateAppConfig({ languages })`, ritorna `getLanguages()`).
  - `wantedLanguages(kind: 'audio'|'subtitles'): string[]` — codici con quel flag attivo.

- [ ] **Step 1: Scrivi i test**

```js
test('primaryLang riduce al codice principale', () => {
  assert.equal(primaryLang('it-IT'), 'it');
  assert.equal(primaryLang('zh-Hans'), 'zh');
  assert.equal(primaryLang('en-orig'), 'en');
  assert.equal(primaryLang(null), null);
});
test('languageLabel in italiano', () => {
  assert.equal(languageLabel('it'), 'Italiano');
  assert.equal(languageLabel('en'), 'Inglese');
});
test('parseLanguages scarta voci non valide e duplicati', () => {
  assert.deepEqual(parseLanguages([
    { code: 'it', audio: true, subtitles: 1 }, { code: 'IT-it', audio: false },
    { code: '???' }, 'en', null
  ]), [{ code: 'it', audio: true, subtitles: true }]);
  assert.deepEqual(parseLanguages(undefined), []);
});
```

- [ ] **Step 2: Esegui e verifica che fallisca** — `npm test --workspace @catalog/core` → FAIL (modulo mancante).
- [ ] **Step 3: Implementa** `core/src/tracks/languages.js` e il default in `appConfig.js`; esporta da `core/src/index.js` tutti i nomi elencati sopra.
- [ ] **Step 4: Test verdi** — stesso comando → PASS.
- [ ] **Step 5: Commit** — `git commit -m "Lingue: impostazione languages e utilità sui codici"`

---

### Task 2: Cosa offre YouTube (lettura delle informazioni yt-dlp)

**Files:**
- Create: `core/src/tracks/available.js`
- Create: `core/test/fixtures/info-multiaudio.json` (ridotto a mano: `language: 'en'`, formati audio `140-23` en-US original `language_preference:10`, `140-drc` en-US, `140-16` it m4a, `251-17` it webm, `251-23` en-US webm, un formato video; `subtitles: { 'it': [...] }` vuoto o presente secondo i test; `automatic_captions: { 'en-orig': [...], 'en': [...], 'it': [...], 'de': [...] }`)
- Test: `core/test/tracks.available.test.js`

**Interfaces:**
- Consumes: `primaryLang`, `languageLabel` (Task 1).
- Produces:
  - `originalAudioLang(info): string|null` — `primaryLang` del formato audio con `language_preference >= 10` o `/original/i` in `format_note`; ripiego `primaryLang(info.language)`.
  - `availableAudio(info): Array<{ lang, code, label, original: boolean }>` — una voce per lingua principale, `code` = `language` esatto del formato (preferendo quello con m4a), escluso tutto ciò con `drc` nel `format_id`; originale per primo, poi per `label`.
  - `pickSubtitle(info, lang): { code: string, auto: boolean } | null` — prima `info.subtitles` (chiave con `primaryLang === lang`, esclusa `live_chat`), poi `info.automatic_captions`: se `lang` è la lingua originale preferisci `<lang>-orig`, poi `<lang>`; altrimenti `<lang>` esatto.
  - `availableSubtitles(info): Array<{ lang, label, auto: boolean }>` — tutte le lingue per cui `pickSubtitle` dà un risultato, prima quelle del creator.

- [ ] **Step 1: Scrivi i test**

```js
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
```

- [ ] **Step 2: Verifica che fallisca** — `npm test --workspace @catalog/core` → FAIL.
- [ ] **Step 3: Implementa** `core/src/tracks/available.js` (un formato senza `language` conta come originale con `code: null`).
- [ ] **Step 4: Test verdi.**
- [ ] **Step 5: Commit** — `"Lingue: lettura di audio e sottotitoli disponibili da yt-dlp"`

---

### Task 3: File traccia — nomi, scansione, pulizia VTT

**Files:**
- Create: `core/src/tracks/sidecars.js`, `core/src/tracks/vtt.js`
- Test: `core/test/tracks.sidecars.test.js`, `core/test/tracks.vtt.test.js`

**Interfaces:**
- Produces:
  - `trackRelPath(videoRel: string, lang: string, ext: 'm4a'|'opus'|'vtt'): string` — `'Ch/Titolo [id].mp4'` + `it` + `m4a` → `'Ch/Titolo [id].it.m4a'`.
  - `TRACK_FILE_RE = /\.([a-z]{2,3})\.(m4a|opus|vtt)$/i`; `isTrackFile(basename): boolean`.
  - `scanTracks(videosDir: string, videoRel: string): { audio: Array<{lang, file}>, subtitles: Array<{lang, file}> }` — legge la cartella del video, prende i file che iniziano con `<base>.` e rispettano `TRACK_FILE_RE`; ignora `._*`; ordinati per `lang`. Cartella illeggibile → liste vuote.
  - `mergeTrackInfo(scan, previous): { audio: [...], subtitles: [...] }` — `previous` ha la stessa forma di `video.tracks` (può mancare). Per i sottotitoli `auto` viene da `previous` (default `false`); `label` = `languageLabel(lang)`, più ` (automatici)` se `auto`. Per l'audio `label` = `languageLabel(lang)`, `codec` = `'aac'` se `.m4a`, `'opus'` se `.opus`.
  - `cleanAutoVtt(text: string): string` — toglie i tag di tempo in riga (`<00:00:01.000>`, `<c>`, `</c>`) e le righe identiche alla riga del cue precedente; scarta i cue rimasti vuoti; conserva l'intestazione `WEBVTT`.

- [ ] **Step 1: Scrivi i test** (cartella temporanea con `mkdtempSync`)

```js
test('trackRelPath con parentesi e spazi', () => {
  assert.equal(trackRelPath('Ch/Tit [x] #1 [abc].mp4', 'it', 'vtt'), 'Ch/Tit [x] #1 [abc].it.vtt');
});
test('scanTracks trova solo le tracce di quel video', () => {
  // file: 'A [id1].mp4', 'A [id1].it.m4a', 'A [id1].en.vtt', 'A [id1].info.json',
  //       'A [id1].it.webm', '._A [id1].it.m4a', 'B [id2].it.m4a'
  assert.deepEqual(scanTracks(dir, 'A [id1].mp4'), {
    audio: [{ lang: 'it', file: 'A [id1].it.m4a' }],
    subtitles: [{ lang: 'en', file: 'A [id1].en.vtt' }]
  });
});
test('cleanAutoVtt toglie righe ripetute e tag di tempo', () => {
  const raw = 'WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nciao<00:00:01.500><c> a</c>\n\n00:00:02.000 --> 00:00:03.000\nciao a\ntutti\n';
  assert.equal(cleanAutoVtt(raw), 'WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nciao a\n\n00:00:02.000 --> 00:00:03.000\ntutti\n');
});
```

- [ ] **Step 2: Verifica che fallisca.**
- [ ] **Step 3: Implementa** i due moduli.
- [ ] **Step 4: Test verdi.**
- [ ] **Step 5: Commit** — `"Lingue: nomi e scansione dei file traccia, pulizia dei VTT automatici"`

---

### Task 4: Download delle tracce con yt-dlp, automatico dopo il video

**Files:**
- Create: `core/src/tracks/fetchTracks.js`
- Modify: `core/src/ytdlp/ytdlpWrapper.js` — esporta `runYtdlp`; nuova `export function baseYtdlpArgs(paths, url, { useCookies })` (js-runtimes, player_client, `--newline`, ffmpeg-location, cookie, impersonate) usata anche da `buildAudioOnlyArgs`; in `downloadVideo` dopo la promozione dalla staging chiama `addTracksAfterDownload`; `resolveVideoInfo` aggiunge `availableTracks: { audio: availableAudio(info), subtitles: availableSubtitles(info) }`; `mapInfoJsonToVideoFields` non tocca `tracks`.
- Test: `core/test/tracks.fetch.test.js`

**Interfaces:**
- Consumes: Task 1–3.
- Produces:
  - `audioTrackSelector(code: string): string` → `` `ba[language=${code}][format_id!*=drc][ext=m4a]/ba[language=${code}][format_id!*=drc]` ``
  - `subtitleArgs({ code, auto }): string[]` → `['--skip-download', auto ? '--write-auto-subs' : '--write-subs', '--sub-langs', code, '--sub-format', 'vtt']`
  - `planTracks({ info, have: {audio:string[], subtitles:string[]}, wantAudio: string[], wantSubtitles: string[], excluded?: {audio,subtitles} }): { audio: Array<{lang, code}>, subtitles: Array<{lang, code, auto}> }` — esclude lingua originale (solo audio), già presenti, escluse, non disponibili.
  - `async fetchTracks({ paths, url, videoRel, plan, onLog, onProgress, signal, run = runYtdlp }): Promise<{ added: { audio: string[], subtitles: Array<{lang, auto:boolean}> }, failed: Array<{kind, lang, error}> }>` — per ogni voce scarica in un temporaneo `<base>.<lang>.__tmp.%(ext)s` nella cartella del video, poi rinomina sul nome finale (`trackRelPath`); opus non m4a → `-x --audio-format opus` (yt-dlp copia senza ricodificare); sottotitoli automatici passati da `cleanAutoVtt`. Ripiego coi cookie come il download principale. Errore di una voce → in `failed`, si continua; `signal.aborted` → cancella i temporanei e rilancia.
  - `tracksAfterFetch(videosDir, videoRel, previousTracks, added): tracks` — `mergeTrackInfo(scanTracks(videosDir, videoRel), previous)` dove `previous` = `previousTracks` con aggiunte le voci `{lang, auto}` di `added.subtitles` (sostituiscono quelle con la stessa `lang`). Usata qui e dal job di Task 6.
  - `async addTracksAfterDownload(paths, { videoId, url, videoRel, info, onLog, onProgress, signal })` — legge `tracks` e `tracksExcluded` della scheda dal catalogo (`readCatalog`; scheda assente → vuoti), usa `wantedLanguages`, scrive `⚠ Traccia <tipo> <lingua> non scaricata: …` per ogni fallimento, mai lancia (tranne abort). Ritorna `tracksAfterFetch(...)`.

- [ ] **Step 1: Scrivi i test** (funzioni pure, nessuna rete)

```js
test('selettore audio senza DRC, m4a preferito', () => {
  assert.equal(audioTrackSelector('it'), 'ba[language=it][format_id!*=drc][ext=m4a]/ba[language=it][format_id!*=drc]');
});
test('planTracks salta originale, presenti, escluse, non disponibili', () => {
  const p = planTracks({ info, have: { audio: [], subtitles: ['de'] },
    wantAudio: ['en', 'it', 'ja'], wantSubtitles: ['it', 'de', 'fr'],
    excluded: { audio: [], subtitles: ['fr'] } });
  assert.deepEqual(p.audio, [{ lang: 'it', code: 'it' }]);
  assert.deepEqual(p.subtitles, [{ lang: 'it', code: 'it', auto: true }]);
});
test('abort: nessun temporaneo resta accanto al video', async () => {
  // runYtdlp finto (iniettato via parametro opzionale `run`) che crea
  // '<base>.it.__tmp.m4a.part' e poi lancia con signal abortito
  // → dopo il rifiuto la cartella contiene solo il video
});
```
  `fetchTracks` accetta un parametro opzionale `run = runYtdlp` per questo test.

- [ ] **Step 2: Verifica che fallisca.**
- [ ] **Step 3: Implementa** `fetchTracks.js` e le modifiche al wrapper. In `downloadVideo`, dopo `promoteStaged`/download diretto: legge `info` da `readMetadata(videoId)` (già consolidato da `finalizeDownload`), chiama `addTracksAfterDownload`, mette il risultato in `fields.tracks`.
- [ ] **Step 4: Test verdi** + `npm test --workspace @catalog/core` intero verde.
- [ ] **Step 5: Commit** — `"Lingue: download delle tracce dopo il video"`

---

### Task 5: Catalogo e ciclo di vita dei file

**Files:**
- Modify: `core/src/catalog/catalogStore.js` (`reconcileWithDisk`)
- Modify: `core/src/services/libraryService.js` (`removeVideoFromLibrary`, `reorganizeLibrary`, `buildVideoFileIndex`)
- Modify: `core/src/ytdlp/ytdlpWrapper.js` (`cleanupFailedDownloadArtifacts`, `findDownloadedFiles`)
- Modify: `core/src/services/mergeService.js` (`normalizeIncomingVideo`: `tracks: { audio: [], subtitles: [] }`)
- Create: `core/src/tracks/trackService.js`
- Test: `core/test/tracks.lifecycle.test.js`

**Interfaces:**
- Consumes: Task 3–4.
- Produces:
  - `applyTrackScan(video, videosDir): boolean` (in `trackService.js`) — `video.tracks = mergeTrackInfo(scanTracks(...), video.tracks)`; senza video scaricato → `{audio:[],subtitles:[]}`; ritorna se è cambiato. Chiamata da `reconcileWithDisk` per ogni video.
  - `async removeTrack(videoId, kind: 'audio'|'subtitles', lang): Promise<video>` — cancella il file, aggiorna `tracks`, aggiunge `lang` a `tracksExcluded[kind]`.
  - `trackFilesOf(video): string[]` — percorsi relativi di tutte le tracce.
  - `deleteVideoFile` invariato: le tracce restano. `removeVideoFromLibrary({deleteFiles:true})` cancella anche `trackFilesOf(video)`. `reorganizeLibrary` sposta ogni traccia sul nuovo `trackRelPath`. `cleanupFailedDownloadArtifacts` salta `isTrackFile`.

- [ ] **Step 1: Scrivi i test** (cartella temporanea come libreria finta `{ videosDir }`)

```js
test('reconcile rileva tracce aggiunte a mano e tiene label/auto', () => {
  // video con tracks.subtitles = [{lang:'it', auto:true, label:'Italiano (automatici)'}],
  // su disco anche 'X [id].en.vtt' → dopo applyTrackScan: it tiene auto:true, en c'è con auto:false
});
test('cleanup di un download fallito non tocca le tracce', () => {
  // file: 'X [id].info.json', 'X [id].it.m4a', 'X [id].it.vtt'
  // dopo cleanupFailedDownloadArtifacts: restano solo le due tracce
});
test('removeTrack esclude la lingua per il futuro', async () => { /* tracksExcluded.audio = ['it'] */ });
test('findDownloadedFiles non scambia una traccia per il video', () => {
  // solo 'X [id].it.m4a' e 'X [id].info.json' → videoFile null
});
```
  `cleanupFailedDownloadArtifacts` e `findDownloadedFiles` vanno esportate (solo per i test) con un commento che lo dice.

- [ ] **Step 2: Verifica che fallisca.**
- [ ] **Step 3: Implementa.**
- [ ] **Step 4: Test verdi**, suite core intera verde.
- [ ] **Step 5: Commit** — `"Lingue: le tracce seguono il video (riconciliazione, cancellazione, riorganizzazione)"`

---

### Task 6: Job «addTracks» e API del server

**Files:**
- Create: `core/src/jobs/jobs/addTracks.js`
- Modify: `core/src/index.js` (`registerJobHandler('addTracks', addTracksJob, { interruptible: true })`)
- Modify: `core/src/jobs/jobManager.js` (`DOWNLOAD_TYPES` include `'addTracks'`)
- Modify: `packages/server/src/routes/config.routes.js`, `packages/server/src/routes/videos.routes.js`, `packages/server/src/lib/publicVideo.js`
- Modify: `packages/web/src/api/client.js`
- Test: `core/test/tracks.job.test.js` (solo la validazione dei parametri)

**Interfaces:**
- Consumes: Task 1–5.
- Produces:
  - Job `addTracks` params `{ videoId, audio: string[], subtitles: string[] }`: richiede video scaricato; `info` da `resolveVideoInfo(webpageUrl)` (ripiego `readMetadata`); toglie le lingue richieste da `tracksExcluded`; `planTracks` con `wantAudio/wantSubtitles` = richieste; `fetchTracks`; aggiorna `tracks`. Esito `{ added, failed }`; se tutto fallisce, lancia.
  - `GET /config` aggiunge `languages` e `languageChoices: [{ code, label }]`; `POST /config/languages` body `{ languages }` → `setLanguages`.
  - `GET /videos/:id/tracks` → `{ present: tracks, excluded: tracksExcluded, available: { audio, subtitles }, live: boolean }` (`live:false` se si è usato il ripiego sui metadati salvati).
  - `POST /videos/:id/tracks` body `{ audio, subtitles }` → `{ jobId }`.
  - `DELETE /videos/:id/tracks/:kind/:lang` → video aggiornato.
  - `publicVideo`: aggiunge `tracks.subtitles[].url = '/media/videos/' + encodeRelPath(file)` e `tracks.audio[]` (senza URL).
  - client web: `getVideoTracks(id)`, `addVideoTracks(id, {audio, subtitles})`, `removeVideoTrack(id, kind, lang)`, `setLanguagesConfig(languages)`.

- [ ] **Step 1: Test** — `addTracksJob` rifiuta `videoId` mancante, liste vuote, `kind` diverso da audio/subtitles (messaggi in italiano).
- [ ] **Step 2: Verifica che fallisca.**
- [ ] **Step 3: Implementa** job, route e client.
- [ ] **Step 4: Test verdi**; poi `npm run web:start:local` in una libreria temporanea e `curl` su `GET /config` (campo `languages: []`) e `GET /videos/<id>/tracks` di un video di prova.
- [ ] **Step 5: Commit** — `"Lingue: job addTracks e API"`

---

### Task 7: vod-stream lato server — gruppo audio HLS

**Files:**
- Modify: `packages/vod-stream/src/server/index.js`, `playlists.js`, `encoder.js`
- Modify: `packages/vod-stream/README.md` (nuova opzione e rotte)
- Modify: `packages/server/src/media/mediaRoutes.js` (passa `resolveTracks`)
- Test: `packages/vod-stream/test/audio-tracks.test.js`

**Interfaces:**
- Produces:
  - Opzione `resolveTracks?: (id) => Promise<Array<{ id: string, lang: string, label: string, file: string }>>` (Ondo: `id = lang`, `file` assoluto della traccia audio).
  - `info.json` aggiunge `audioTracks: Array<{ id, lang, label, default }>` — vuoto senza extra; con extra la prima è `{ id: 'orig', lang: <tag lingua del flusso o null>, label: 'Originale', default: true }`.
  - Rotte nuove, solo con extra: `a-<trackId>/index.m3u8`, `a-<trackId>/<n>.ts` (solo audio, AAC, stessa griglia); `<qualità>-v/index.m3u8`, `<qualità>-v/<n>.ts` (video senza audio, `-an`); `master-<qualità>.m3u8` (una variante + gruppo audio). `master.m3u8` con extra: `#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="<label>",LANGUAGE="<lang>",DEFAULT=<YES|NO>,AUTOSELECT=YES,URI="a-<id>/index.m3u8"` e varianti `<qualità>-v/index.m3u8` con `AUDIO="aud"`.
  - `playlists.js`: `masterPlaylist(renditions, { hasAudio, fps, audioTracks? })` — con `audioTracks` non vuoto produce il formato sopra; senza, output identico a oggi.
  - `encoder.js`: le rendition accettano `sourceFile` (input alternativo) e `noAudio: true`.

- [ ] **Step 1: Scrivi i test**

```js
test('master senza tracce extra identico a prima', () => {
  assert.equal(masterPlaylist(R, { hasAudio: true, fps: 30 }), masterPlaylist(R, { hasAudio: true, fps: 30, audioTracks: [] }));
});
test('master con tracce: gruppo audio e varianti senza audio', () => {
  const m = masterPlaylist(R, { hasAudio: true, fps: 30, audioTracks: [
    { id: 'orig', lang: 'en', label: 'Originale', default: true },
    { id: 'it', lang: 'it', label: 'Italiano', default: false }] });
  assert.match(m, /TYPE=AUDIO,GROUP-ID="aud",NAME="Italiano",LANGUAGE="it",DEFAULT=NO,AUTOSELECT=YES,URI="a-it\/index.m3u8"/);
  assert.match(m, /AUDIO="aud"/);
  assert.match(m, /360p-v\/index.m3u8/);
});
test('segmento audio da traccia esterna', async () => {
  // ffmpeg: video h264+aac 12 s e un .m4a sine 12 s; server con resolveTracks
  // GET a-it/0.ts → 200 video/mp2t; GET 360p-v/0.ts → ffprobe: nessun flusso audio
});
```

- [ ] **Step 2: Verifica che fallisca** — `npm test --workspace vod-stream`.
- [ ] **Step 3: Implementa.**
- [ ] **Step 4: Test verdi** (anche lo smoke test esistente).
- [ ] **Step 5: Commit** — `"vod-stream: tracce audio alternative in HLS"`

---

### Task 8: vod-stream lato client — cambio lingua

**Files:**
- Modify: `packages/vod-stream/src/client/index.js`, `README.md`

**Interfaces:**
- Consumes: `info.audioTracks`, rotte di Task 7.
- Produces sul controller di `attachVideo`:
  - `audioTracks` (getter, da `info.audioTracks`), `audioTrack` (getter, id attivo, iniziale `'orig'`).
  - `setAudioTrack(id): Promise<void>` — in `direct` con `id !== 'orig'`: passa a HLS `master.m3u8` dal punto attuale (stato play/pausa conservato) e seleziona la traccia; in HLS con hls.js: `hls.audioTrack = indice` (per `NAME`/`LANGUAGE`, appena `MANIFEST_PARSED`); HLS nativo: `video.audioTracks[i].enabled`.
  - `qualities` esclude `'original'` se `audioTrack !== 'orig'`; con tracce extra una qualità fissa carica `master-<q>.m3u8`, `'audio'` carica `a-<audioTrack>/index.m3u8`.
  - nuovo callback `o.onAudioTrackChange?.(id)`.

- [ ] **Step 1: Test manuale guidato** (il client non ha test automatici): `packages/vod-stream/example` con un video + traccia — documenta nel README l'esempio con `resolveTracks`.
- [ ] **Step 2: Implementa.**
- [ ] **Step 3: Verifica** nell'esempio, in Chrome: cambio lingua senza salto di posizione; «Originale» sparisce dalle qualità con lingua ≠ originale; 720p e Solo audio restano nella lingua scelta.
- [ ] **Step 4: Commit** — `"vod-stream client: scelta della traccia audio"`

---

### Task 9: Impostazioni — gruppo «Lingue»

**Files:**
- Modify: `packages/web/src/pages/SettingsPage.jsx`, `packages/web/src/styles/global.css`

**Interfaces:**
- Consumes: `GET /config` (`languages`, `languageChoices`), `setLanguagesConfig` (Task 6).
- Produces: gruppo `set-languages`, titolo «Lingue», scope «Server», descrizione: «Tracce audio e sottotitoli da scaricare in automatico con ogni nuovo video. Il video originale non cambia: le tracce si salvano accanto.» Tabella Lingua · Audio · Sottotitoli con un interruttore per cella; salva a ogni modifica (stesso schema busy/error del gruppo «Qualità predefinita»).

- [ ] **Step 1: Implementa** seguendo `SettingGroup` esistente.
- [ ] **Step 2: Verifica** — `npm run web:build` senza errori; nel browser cambiare un interruttore, ricaricare: lo stato resta; `config/web.json` contiene `languages`.
- [ ] **Step 3: Commit** — `"Web: impostazioni delle lingue"`

---

### Task 10: Pagina video — «Tracce audio e sottotitoli»

**Files:**
- Create: `packages/web/src/components/TracksPanel.jsx`
- Modify: `packages/web/src/pages/VideoDetailPage.jsx`, `packages/web/src/styles/global.css`

**Interfaces:**
- Consumes: `getVideoTracks`, `addVideoTracks`, `removeVideoTrack` (Task 6); toast e `getJob` come `downloadActions.js`.
- Produces: `<TracksPanel videoId downloaded onChanged />` visibile solo se il video è scaricato. Mostra «Presenti» (lingua, «automatici» se `auto`, cestino con `confirmDialog`) e «Disponibili su YouTube» (caselle, esclusi i presenti e l'audio originale), pulsante «Scarica selezionate»; caricamento: «Chiedo a YouTube quali lingue ci sono…»; se `live:false`: nota «YouTube non risponde: elenco dai dati salvati, potrebbe non essere aggiornato.»; nessuna lingua: «Nessuna traccia aggiuntiva disponibile per questo video.»

- [ ] **Step 1: Implementa.**
- [ ] **Step 2: Verifica** — build verde; su un video di prova: elenco disponibile, scarica «it» audio+sottotitoli, toast verde, i file compaiono accanto al video, cestino li toglie.
- [ ] **Step 3: Commit** — `"Web: tracce audio e sottotitoli nella pagina del video"`

---

### Task 11: Player — menu lingua e sottotitoli

**Files:**
- Modify: `packages/web/src/components/MiniPlayer.jsx`, `packages/web/src/components/PlayerControls.jsx`, `packages/web/src/lib/playerStore.js` (se serve per la preferenza), `packages/web/src/styles/global.css`

**Interfaces:**
- Consumes: controller di Task 8 (`audioTracks`, `audioTrack`, `setAudioTrack`), `video.tracks.subtitles[].url` (Task 6).
- Produces:
  - Pulsante **CC** nella barra (solo se ci sono sottotitoli): menu «Disattivati» + una voce per lingua; `<track kind="subtitles" src=url srclang=lang label=label>` aggiunti al `<video>`; scelta via `textTracks[i].mode = 'showing'`. Preferenza ricordata in `localStorage` chiave `ondo.subtitleLang` (spenti se assente).
  - In `PlayerSettings`, sezione **Lingua audio** sopra la qualità, solo se `audioTracks.length > 1`; voce attiva evidenziata; durante il passaggio «Preparo l'audio…».

- [ ] **Step 1: Implementa.**
- [ ] **Step 2: Verifica** — build verde; in Chrome e Safari su un video con `it`: CC mostra/nasconde, cambio lingua senza perdere la posizione, a schermo intero i sottotitoli si vedono.
- [ ] **Step 3: Commit** — `"Web: lingua audio e sottotitoli nel player"`

---

### Task 12: Prova reale in Docker

**Files:** nessuno (solo verifica); eventuali correzioni nei file dei task coinvolti.

- [ ] **Step 1:** `cd ~/OndoProva && docker compose up -d --build`; log: `in ascolto su http://localhost:3001`.
- [ ] **Step 2:** Impostazioni → Lingue: Italiano audio+sottotitoli.
- [ ] **Step 3:** Scarica `https://www.youtube.com/watch?v=0e3GPea1Tyg`. Atteso in `~/OndoProva/libreria/videos/<canale>/`: `… [0e3GPea1Tyg].mp4`, `.it.m4a`, `.it.vtt`.
- [ ] **Step 4:** Player: lingua Italiano, CC Italiano, qualità 720p resta in italiano, «Originale» assente finché è attivo l'italiano.
- [ ] **Step 5:** Pagina video: togli l'audio italiano → «Elimina e ri-scarica» → l'audio italiano non torna, i sottotitoli restano.
- [ ] **Step 6:** Scarica un video senza doppiaggi: nessun avviso di errore, nessun menu lingua.
- [ ] **Step 7:** `npm test` e `npm test --workspace vod-stream` verdi; commit di eventuali correzioni.
