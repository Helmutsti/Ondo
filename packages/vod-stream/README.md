# vod-stream

Guardare un video su **qualunque dispositivo**, partendo **subito**, saltando **ovunque**, con la qualità che **sale da sola** fino al massimo.

- Se il browser sa leggere il file così com'è → riceve **il file originale** (massima qualità, nessun carico sul server).
- Se no (iPhone con MKV/AV1/VP9, browser vecchi…) → riceve uno stream **HLS adattivo** in H.264 + AAC che il server **converte al volo con ffmpeg**, a pezzi da 4 secondi, **solo i pezzi che servono**.

Niente dipendenze npm. Serve solo `ffmpeg` (con `libx264`) e `ffprobe`.

---

## Come funziona

```
browser                                   server (vod-stream)
───────                                   ───────────────────
GET <id>/info.json  ───────────────────▶  ffprobe: contenitore, codec, durata
     │                                    → { mimeType: 'video/webm; codecs="av01…, opus"', … }
     ▼
video.canPlayType(mimeType)?
     ├─ sì → <video src="file originale">         (fine: nessuna conversione)
     └─ no → GET <id>/master.m3u8  ──────▶  varianti 360p · 720p · 1080p (mai sopra il file)
              GET <id>/360p/index.m3u8 ──▶  playlist VOD COMPLETA, calcolata dalla durata
              GET <id>/360p/0.ts  ───────▶  segmento 0: in cache? subito.
                                              no? ffmpeg parte da lì e lo produce (~0,5 s)
              … l'ABR del player passa a 720p/1080p appena la rete regge …
              salto al minuto 40 ─────────▶  GET <id>/1080p/600.ts → ffmpeg riparte dal minuto 40
```

Le scelte che lo rendono veloce:

| | |
|---|---|
| **Playlist VOD completa da subito** | Il player conosce la durata vera e la barra copre tutto il video: niente "in diretta", salto in qualunque punto. |
| **Segmenti su richiesta** | Una conversione parte dal segmento chiesto, non dall'inizio del video. Un salto lontano la fa ripartire da lì. |
| **Prima la qualità leggera** | La prima variante del master (360p) si produce in mezzo secondo anche da un AV1 1080p60; poi il player sale. |
| **Fotogrammi chiave sulla griglia** | Ogni segmento dura esattamente `segmentSeconds` e ha timestamp assoluti: pezzi prodotti da conversioni diverse si incastrano senza scatti. |
| **Al massimo 30 fps e 1080p** (configurabile) | Dimezza il lavoro sui video a 60 fps; i 4K si guardano in 1080p. |
| **Cache** | Un segmento già prodotto si serve dal disco. Oltre `maxCacheBytes` si cancellano i video toccati meno di recente. |
| **Risparmio di CPU** | Una conversione troppo avanti rispetto a chi guarda viene sospesa (SIGSTOP) e ripresa quando serve; quelle senza richieste per `idleTimeoutMs` vengono chiuse; al massimo `maxJobs` insieme. |

---

## Installazione

Copia la cartella nel progetto (o usala come dipendenza git), poi:

```jsonc
// package.json del progetto
"dependencies": { "vod-stream": "file:./vod-stream" }
```

Requisiti: Node.js ≥ 18, `ffmpeg` e `ffprobe` nel PATH (o percorsi espliciti nelle opzioni). Il build di ffmpeg deve avere `libx264`; per leggere file AV1 serve `libdav1d` (presente nei build statici di BtbN e johnvansickle, e in Homebrew).

---

## Lato server

### Con Express

```js
import express from 'express';
import { createVodStream } from 'vod-stream';

const vod = createVodStream({
  // id (quello che userai negli URL) → percorso assoluto del file, o null se non esiste
  resolveFile: async (id) => db.videos.get(id)?.path ?? null,
  // dove tenere i segmenti convertiti: un disco LOCALE e veloce, non un NAS
  cacheDir: '/var/cache/vod-stream',
  log: console.log,
});

app.use('/stream', vod.handler);
// il file originale lo servi tu, con supporto Range (express.static lo fa già)
app.use('/files', express.static('/percorso/dei/video'));
```

### Con `http` di Node

```js
http.createServer((req, res) => {
  if (req.url.startsWith('/stream/')) {
    req.url = req.url.slice('/stream'.length); // l'handler vuole l'URL relativo al montaggio
    return vod.handler(req, res);
  }
  // …
});
```

### Rotte

Sotto il punto di montaggio, con `<id>` codificato con `encodeURIComponent`:

| Rotta | Contenuto |
|---|---|
| `GET <id>/info.json` | `{ duration, container, mimeType, videoCodec, audioCodec, width, height, fps, renditions[], masterPlaylist, audioPlaylist, audioTracks[] }` |
| `GET <id>/master.m3u8` | Playlist principale, una variante per qualità. La prima è quella di partenza. |
| `GET <id>/<qualità>/index.m3u8` | Playlist VOD completa di una qualità. |
| `GET <id>/<qualità>/<n>.ts` | Segmento `n` (MPEG-TS, H.264 + AAC), prodotto se non è in cache. |
| `GET <id>/audio/index.m3u8` | Solo l'audio (AAC), segmenti in `<id>/audio/<n>.ts`. Fuori dal master. |

#### Tracce audio alternative

Con l'opzione `resolveTracks` un video può avere altre lingue in file a parte (es. `Titolo.it.m4a`). Se ne ha almeno una:

| Rotta | Contenuto |
|---|---|
| `GET <id>/master.m3u8` | Dichiara il gruppo audio `aud` (`#EXT-X-MEDIA:TYPE=AUDIO`): prima `orig`, l'audio del file (`DEFAULT=YES`), poi una voce per traccia. Le varianti puntano a `<qualità>-v/index.m3u8` con `AUDIO="aud"`. |
| `GET <id>/master-<qualità>.m3u8` | Una sola variante più il gruppo audio: la qualità fissa che tiene la lingua scelta (anche su Safari). |
| `GET <id>/<qualità>-v/…` | Come `<qualità>/`, ma video senza audio. |
| `GET <id>/a-<traccia>/…` | Solo audio (AAC) di una traccia, sulla stessa griglia dei segmenti video. `a-orig/` è l'audio del file. Una traccia più corta del video si allunga con silenzio. |

`info.json` le elenca in `audioTracks: [{ id, lang, label, default }]` (`lang` dell'originale: il tag del flusso, o `null`). Senza tracce extra `audioTracks` è vuoto, le rotte qui sopra rispondono 404 e il master è quello di sempre.

### Opzioni

| Opzione | Predefinito | |
|---|---|---|
| `resolveFile(id)` | — obbligatoria | Percorso assoluto del file, o `null` → 404. |
| `resolveTracks(id)` | nessuna | Tracce audio extra: `[{ id, lang, label, file }]` (`id` per gli URL, `[A-Za-z0-9_-]`; `file` assoluto). File mancanti, id non validi o un errore valgono «nessuna traccia»: l'originale si riproduce comunque. |
| `cacheDir` | — obbligatoria | Cartella dei segmenti. Su disco locale. |
| `ffmpegPath`, `ffprobePath` | `'ffmpeg'`, `'ffprobe'` | |
| `segmentSeconds` | `4` | Durata di un segmento. Più corto = salti più rapidi, più richieste. |
| `renditions` | 360p · 720p · 1080p · 1440p · 2160p | `[{ name, height, videoBitrate, audioBitrate }]`. Si usano solo quelle ≤ risoluzione del file e ≤ `maxHeight`. |
| `maxHeight` | `1080` | Qualità massima prodotta. |
| `maxFps` | `30` | Sopra, si convertono a 30 fps. |
| `startRendition` | la prima (`'360p'`) | Variante di partenza (prima nel master). |
| `preset` | `'veryfast'` | Preset di x264. `superfast`/`ultrafast` se la CPU è poca. |
| `maxJobs` | `3` | Conversioni contemporanee. |
| `maxCacheBytes` | 2 GB | Oltre, si cancellano i video meno recenti. |
| `idleTimeoutMs` | `60000` | Una conversione senza richieste per questo tempo viene chiusa. |
| `maxAheadSeconds` | `90` | Oltre questo anticipo su chi guarda, la conversione si sospende. |
| `segmentTimeoutMs` | `45000` | Attesa massima di un segmento. |
| `cors` | `false` | `true` aggiunge `Access-Control-Allow-Origin: *`. |
| `log(msg)` | nessuno | Messaggi di diagnosi (conversioni avviate, chiuse, errori ffmpeg). |

Restituisce `{ handler, info(id), close(), cachePath(id) }`.

---

## Lato browser

```js
import { attachVideo, watchBuffering } from 'vod-stream/client';

const video = document.querySelector('video');

// Animazione di caricamento: true all'avvio, dopo un salto, quando la rete non tiene il passo.
const stopWatching = watchBuffering(video, (buffering) => spinner.hidden = !buffering);

const player = await attachVideo(video, {
  infoUrl: `/stream/${encodeURIComponent(id)}/info.json`,
  directUrl: `/files/${encodeURIComponent(fileName)}`,
  // hls.js serve solo dove HLS non è nativo (Chrome/Firefox/Android) E il file non è leggibile:
  // caricalo pigramente, così chi non ne ha bisogno non lo scarica.
  loadHls: () => import('hls.js').then((m) => m.default),
  onModeChange: (mode, url) => console.log(mode, url), // 'direct' | 'hls'
});

video.play();
// cambio video o smontaggio:
player.destroy();
```

| Opzione di `attachVideo` | |
|---|---|
| `infoUrl` | URL di `<id>/info.json`. |
| `directUrl` | URL del file originale (senza: sempre HLS). |
| `loadHls()` | Restituisce la classe `Hls` di hls.js (`npm i hls.js`). Senza, dove HLS non è nativo si usa il file. |
| `preferHls` | `true` = HLS anche se il file sarebbe leggibile (utile per provare). |
| `quality` | Qualità di partenza: `'auto'` (predefinita), `'original'`, una delle `info.renditions` (`'720p'`…) o `'audio'`. Se per quel video non c'è, `'auto'`. |
| `startTime` | Secondi da cui partire. |
| `audioTrack` | Lingua di partenza (un id di `info.audioTracks`); se il video non l'ha più, la predefinita. |
| `hlsConfig` | Opzioni in più per hls.js. |
| `onModeChange(mode, url)` | Avvisa quale sorgente è in uso. |
| `onQualityChange(quality)` | Avvisa quando la qualità cambia, anche per un ripiego automatico. |
| `onAudioTrackChange(id)` | Avvisa quando cambia la lingua audio. |

Il player restituito ha `quality`, `qualities` (quelle che si possono chiedere, nell'ordine da mostrare in un menu) e `setQuality(q)`, che cambia sorgente restando allo stesso punto, alla stessa velocità, in pausa o in riproduzione com'era. Una qualità fissa punta alla sola playlist di quella variante: funziona anche con l'HLS nativo di Safari, che altrimenti non lascia scegliere.

**Solo audio** (`'audio'`): `<id>/audio/index.m3u8`, AAC senza video, fuori dal master perché l'adattivo non lo scelga da sé. Non si converte il video, quindi parte subito e il server quasi non lavora.

**Lingue audio** (se il server ha `resolveTracks` e il video ha tracce extra): il player ha anche `audioTracks` (quelle di `info.audioTracks`: `{ id, lang, label, default }`), `audioTrack` (l'id in uso, all'inizio la traccia predefinita, di solito `'orig'`) e `setAudioTrack(id)`, che cambia lingua dal punto in cui si è, in pausa o in riproduzione com'era.

```js
// un menu delle lingue, solo se ce ne sono
for (const t of player.audioTracks) menu.append(new Option(t.label, t.id));
menu.value = player.audioTrack;
menu.onchange = async () => {
  await player.setAudioTrack(menu.value);
  rebuildQualityMenu(player.qualities); // «original» compare e sparisce con la lingua
};
```

- Il file originale ha solo il suo audio: con un'altra lingua si passa a HLS (`master.m3u8`) e `'original'` sparisce da `qualities` finché non si torna a `'orig'`.
- Dentro l'HLS il cambio non ricarica niente: hls.js (`hls.audioTrack`) o Safari (`video.audioTracks`) scelgono la traccia del gruppo `aud`.
- Chrome e Brave recenti leggono l'HLS da soli ma non hanno `video.audioTracks`: con le lingue lì si usa hls.js (se c'è `loadHls`). Senza hls.js resta il nativo, che suona solo la traccia predefinita, e `audioTrack` lo rispecchia.
- Una qualità fissa usa `master-<qualità>.m3u8` e `'audio'` usa `a-<lingua>/index.m3u8`: restano nella lingua scelta.
- Se il player non trova la lingua chiesta tra le sue tracce, resta su quella che ha (`audioTrack` non cambia, `onAudioTrackChange` non scatta) e lo scrive con `console.warn`.
- Cambi uno sopra l'altro (lingua, poi subito qualità) valgono per l'ultimo: un caricamento superato non monta la sua sorgente.
- Senza HLS possibile (né nativo né `loadHls`) `audioTracks` è vuoto. Senza tracce extra non cambia niente rispetto a sopra.

Le decisioni (quale sorgente per una qualità e una lingua, quali qualità offrire, quale traccia del player è una lingua) sono esportate come funzioni pure — `chooseSource`, `listQualities`, `findTrackIndex` — e provate in `test/client-audio.test.js`.

La scelta:

1. **MKV su Safari/iPhone → HLS.** Safari non apre gli MKV, qualunque codec contengano.
2. **MKV altrove → file.** Chrome e Firefox li leggono (anche se `canPlayType` dice di no).
3. **Il resto → `video.canPlayType(mimeType)`** con il tipo completo, codec compresi.
4. **Ripiego:** se il file dà errore in riproduzione, o parte solo l'audio perché il browser non ne decodifica il video (larghezza 0), si passa a HLS dal punto in cui si era.

HLS nativo (Safari, iPhone, iPad) non ha bisogno di hls.js.

---

## Provarlo

```bash
npm test                              # prova completa con ffmpeg vero (genera video AV1 e H.264 di prova)
node example/server.js ~/Video        # pagina di prova su http://localhost:8090, anche dall'iPhone
```

Nell'esempio la casella **forza HLS** obbliga la conversione anche su un browser che leggerebbe il file. I menu **qualità** e **lingua** usano `setQuality` e `setAudioTrack`. Le altre lingue sono file accanto al video, letti con `resolveTracks`:

```
~/Video/Concerto.mp4
~/Video/Concerto.it.m4a      → lingua «Italiano», id "it"
~/Video/Concerto.fr.opus     → lingua «Francese», id "fr"
```

```js
// example/server.js (in breve)
createVodStream({
  resolveFile: …,
  resolveTracks: async (id) => {
    const base = path.parse(path.basename(id)).name;
    return readdirSync(videosDir).flatMap((f) => {
      const m = /^(.+)\.([a-z]{2,3})\.(m4a|opus)$/.exec(f);
      return m && m[1] === base ? [{ id: m[2], lang: m[2], label: nomeLingua(m[2]), file: path.join(videosDir, f) }] : [];
    });
  },
  …
});
```

Misure su un Mac Apple Silicon (4 core usati da ffmpeg), sorgente **AV1 1080p60**:

| | |
|---|---|
| primo segmento 360p | ~0,6 s |
| avvio nel player (info + playlist + primo segmento) | ~1,6 s |
| salto in un punto non ancora convertito | ~0,5 s |
| segmento in cache | < 10 ms |

---

## Limiti

- **Audio:** si converte sempre in AAC stereo; il multicanale diventa stereo. Si usa la prima traccia audio del file (le altre lingue solo da file a parte, con `resolveTracks`), niente sottotitoli.
- **HDR:** i file HDR/10 bit diventano SDR 8 bit senza tone mapping (colori più spenti).
- **Senza B-frame:** necessari perché i segmenti di conversioni diverse abbiano timestamp coerenti. Il bitrate sale un po', in cambio la codifica è più veloce.
- **Una sola macchina:** sessioni e cache sono in memoria e su disco locale. Con più istanze dietro un bilanciatore serve un'affinità per video.
- **Sicurezza:** `resolveFile` decide quali file sono raggiungibili. Non passare mai l'`id` dritto a un percorso senza controllarlo (vedi l'esempio: `path.basename`).
- **SIGSTOP/SIGCONT:** su Windows la sospensione delle conversioni non c'è; resta la chiusura per inattività.

## Diagnosi

Passa `log: console.log`: vedrai ogni conversione avviata (`dal segmento N`), riavviata per un salto, sospesa, chiusa, e l'errore di ffmpeg se ne esce male (codec non supportato, file rovinato). L'errore arriva anche come risposta 500 al segmento richiesto.
