# Tracce audio e sottotitoli in altre lingue — progetto

Data: 2026-12-18 · Branch: `tracce-audio`

## Perché

Molti video YouTube hanno il doppiaggio in altre lingue (per esempio l'italiano) come
tracce audio alternative, e sottotitoli del creator o generati da YouTube. Oggi Ondo
scarica solo l'audio originale e nessun sottotitolo. L'utente vuole:

- scegliere una volta, nelle Impostazioni, quali lingue scaricare **in automatico**,
  separatamente per audio e sottotitoli;
- aggiungere (o togliere) a mano lingue ai **singoli video**, anche già scaricati:
  decide lui quali video riprendere;
- guardarli **nel player di Ondo**, con il menu lingua e il pulsante sottotitoli.

## Obiettivi

1. Impostazione «Lingue»: per ogni lingua, due interruttori indipendenti, Audio e
   Sottotitoli.
2. A ogni nuovo download (singolo, coda, quick download), dopo il video, Ondo scarica le
   tracce delle lingue attive.
3. Nella pagina del video, la sezione «Tracce audio e sottotitoli» mostra quelle presenti
   e quelle offerte da YouTube, e permette di aggiungerle o toglierle.
4. Player web: menu lingua audio e pulsante sottotitoli.

## Non obiettivi

- Nessuna modifica al file video originale: resta come lo scarica yt-dlp oggi.
- Niente mkv, niente cambio del contenitore predefinito (mp4).
- La CLI non riceve menu nuovi. Il core legge l'impostazione dal file
  dell'applicazione, quindi la CLI può usarla scrivendo a mano `config/ondo.json`.
- Lo userscript `packages/scripter` resta invariato.
- HLS che copia il video senza convertirlo (variante «B»): miglioria futura.

## Anti-obiettivi (sarebbe un fallimento anche se funzionasse)

- Un download che fallisce perché manca una lingua o un sottotitolo. Le tracce sono un
  extra: si salta e si scrive un avviso nel log.
- Tracce che spariscono con «Elimina e ri-scarica», o file traccia orfani quando si toglie
  un video dalla libreria.
- Un file traccia scambiato per il video (oggi il video si riconosce dal marcatore
  `[id]` e dall'estensione mp4/mkv/webm).
- Peggiorare la riproduzione di oggi: chi non sceglie un'altra lingua continua a vedere il
  file originale a qualità piena.

## Approcci considerati

**Dove stanno le tracce**
- *Dentro il file video* (remux con ffmpeg): un solo file portabile, ma il video
  originale viene riscritto. **Scartato dall'utente**: vuole il video pulito.
- *File affiancati* **(scelto)**: `Titolo [id].it.m4a`, `Titolo [id].it.vtt`. Video
  intatto; aggiungere una lingua è veloce. Con questi nomi Jellyfin riconosce audio e
  sottotitoli, VLC e Plex i sottotitoli.

**Come si ascolta un'altra lingua nel browser** (il `<video>` suona solo l'audio del file)
- *Copia temporanea* video + lingua scelta: qualità piena e nessuna CPU, ma un'attesa a
  ogni prima scelta e copie su disco. Scartato.
- *Due lettori* (video muto + `<audio>` sincronizzato): perde la sincronia e sul telefono
  viene bloccato. Scartato.
- *HLS con tracce audio alternative* **(scelto, «A»)**: `vod-stream` già taglia e
  converte il video al volo. Si aggiungono gruppi audio (`EXT-X-MEDIA TYPE=AUDIO`), uno
  per lingua; hls.js e Safari cambiano traccia senza ricaricare. Costo: mentre si guarda
  in un'altra lingua il video è convertito in H.264 (CPU, al massimo 1080p30).
- *HLS con il video copiato* («B»): niente CPU e qualità piena, ma segmenti da tagliare
  sui fotogrammi chiave e VP9/AV1 non leggibili da Safari in HLS. Rinviato.

## Decisioni

### Impostazione

- In `config/<app>.json` (impostazioni dell'applicazione, come `quality`):
  ```json
  "languages": [ { "code": "it", "audio": true, "subtitles": true },
                 { "code": "en", "audio": false, "subtitles": true } ]
  ```
  Default: lista vuota, quindi nessun cambiamento per chi non tocca niente.
- Le lingue offerte nelle Impostazioni sono un elenco fisso delle lingue di doppiaggio
  YouTube più comuni (it, en, es, fr, de, pt, ja, ko, zh-Hans, ru, ar, hi, pl, tr, nl…),
  con il nome in italiano (`Intl.DisplayNames('it')`). *Scelta mia.*
- Si confronta la **lingua principale**: `it` vale per `it`, `it-IT`; `en` vale per
  `en-US`.
- API: `GET /config` aggiunge `languages` e `languageChoices`; `POST /config/languages`
  salva la lista.

### Audio

- Le lingue disponibili si leggono dai formati audio-only delle informazioni di yt-dlp
  (`formats[].language`; `language_preference >= 10` o «original» in `format_note` indica
  l'originale). Varianti con `-drc` nel `format_id` escluse.
- Una lingua che coincide con l'originale si salta: è già nel video.
- Download di una traccia: `-f "ba[language=<codice esatto>][format_id!*=drc][ext=m4a]"`,
  salvata come `<base>.<lingua>.m4a`. Se non c'è m4a, la migliore senza DRC, estratta in
  `<base>.<lingua>.opus` senza ricodifica. Mai `.webm`.
- Stessi argomenti del download principale (js-runtimes, player_client, ffmpeg-location,
  ripiego con i cookie), ma **senza** `--download-archive`, info.json né miniatura.

### Sottotitoli

- Per ogni lingua: prima i sottotitoli del creator (`subtitles`), altrimenti quelli
  automatici (`automatic_captions`). Se il video è in quella lingua, quello automatico
  è la trascrizione (`<lingua>-orig` o `<lingua>`); altrimenti è una traduzione
  automatica di YouTube, che va bene lo stesso (accettato dall'utente). Se non c'è
  niente, si salta.
- Ondo sceglie il codice esatto dalle informazioni e chiama yt-dlp con
  `--skip-download --sub-langs <codice> --sub-format vtt` più **solo** `--write-subs` o
  **solo** `--write-auto-subs`: niente scelte lasciate a yt-dlp.
- Salvati come `<base>.<lingua>.vtt`.
- I VTT automatici di YouTube ripetono le righe (effetto «karaoke»); vanno ripuliti
  togliendo i tag di tempo dentro la riga e le righe ripetute. *Scelta mia; dettagli
  al costruttore.*

### Catalogo

Nella scheda del video, accanto a `video`:
```json
"tracks": {
  "audio":     [ { "lang": "it", "file": "Creator/Titolo [id].it.m4a", "label": "Italiano", "codec": "aac" } ],
  "subtitles": [ { "lang": "it", "file": "Creator/Titolo [id].it.vtt", "label": "Italiano (automatici)", "auto": true } ]
}
```
I percorsi sono relativi a `videosDir`, come `video.localPath`. `lang` è il codice
principale (`it`).

**Fa fede il disco** *(scelta mia, coerente con `reconcileWithDisk` per il video)*: le
tracce sono i file `<base>.<lingua>.(m4a|opus|vtt)` accanto al video. La riconciliazione
del catalogo li rileva (quindi valgono anche file aggiunti a mano o da Jellyfin, e una
libreria puntata su una cartella esistente); il catalogo conserva solo ciò che dal nome
non si ricava (etichetta, `auto`). `mergeService.normalizeIncomingVideo` azzera `tracks`
come azzera `video`.

### Quando si scaricano

- **Automatico**: in `downloadVideo`, dopo che il video è arrivato nella libreria (anche
  dopo l'area di lavoro), con le informazioni appena lette dall'info.json. Si scaricano
  le lingue attive non ancora presenti. Ogni errore è un avviso nel log, tranne
  l'interruzione manuale, che interrompe come oggi.
- **A mano**: nuovo job `addTracks` `{ videoId, audio: [...], subtitles: [...] }` nel
  pool download, interrompibile. Le lingue disponibili si chiedono a YouTube al momento
  (il doppiaggio può essere arrivato dopo il download); se YouTube non risponde, si
  usano i metadati salvati.
- API: `GET /videos/:id/tracks` restituisce `{ present, available }`; `POST
  /videos/:id/tracks` avvia il job; `DELETE /videos/:id/tracks/:kind/:lang` cancella file e
  voce.

### Ciclo di vita dei file

- `cleanupFailedDownloadArtifacts` non deve cancellare le tracce (oggi cancella ogni file
  con `[id]` che non sia video o `.part`).
- `deleteVideoFile` («Elimina e ri-scarica») tiene le tracce. Dopo il nuovo download,
  quelle esistenti non si riscaricano.
- **Le tracce tolte restano tolte** *(decisione dell'utente)*: `DELETE
  /videos/:id/tracks/:kind/:lang` aggiunge la lingua a `tracksExcluded: { audio: [...],
  subtitles: [...] }` nella scheda; il passaggio automatico la salta. Aggiungerla a mano
  dalla pagina del video la toglie dall'elenco.
- `removeVideoFromLibrary` con `deleteFiles` cancella anche le tracce.
- `reorganizeLibrary`, se sposta o rinomina il video, sposta o rinomina anche le tracce e
  aggiorna `tracks`.
- Va controllato ogni altro punto che cerca file per `[id]` (`findDownloadedFiles`,
  `buildVideoFileIndex`, `extractVideoId`) perché i file traccia restino ignorati.

### vod-stream e player

- `createVodStream` riceve un'opzione nuova, `resolveTracks(id)`, che restituisce le
  tracce audio extra (`{ lang, label, file }`). Il pacchetto resta generico e senza
  dipendenze.
- Se un video ha tracce extra, il master HLS dichiara un gruppo audio: l'originale
  (dal video, `DEFAULT=YES`) più una voce per lingua, ognuna con la sua playlist di
  segmenti solo audio, sulla stessa griglia dei segmenti video. Le varianti video,
  in quel caso, sono senza audio e con `AUDIO="aud"`. Senza tracce extra il master resta
  identico a oggi.
- `info.json` di vod-stream elenca le tracce audio.
- Player web (`PlayerControls`, usato da pagina video e mini-player):
  - **Lingua audio**: si vede solo se ci sono tracce extra. Il video parte sempre dal
    file originale. Scegliendo un'altra lingua, il player passa in HLS dallo stesso
    istante; da lì i cambi sono istantanei (hls.js `audioTrack`, Safari `audioTracks`).
    Tornando all'originale si può restare in HLS. *Scelta mia: più semplice, nessun
    secondo salto.*
  - **Lingua e menu qualità** *(proposta accettata)*: mentre è attiva una lingua diversa
    dall'originale, «Originale» non compare nel menu qualità (suonerebbe solo l'audio del
    file). «Auto», le risoluzioni fisse e «Solo audio» restano e mantengono la lingua
    scelta: per una risoluzione fissa vod-stream serve un master con quella sola variante
    più il gruppo audio (vale anche per Safari); «Solo audio» usa la playlist audio della
    lingua scelta.
  - **Sottotitoli (CC)**: un `<track kind="subtitles">` per ogni `.vtt`, servito da
    `/media/videos` con il percorso codificato. Spenti all'avvio; l'ultima lingua scelta
    si ricorda in questo browser. *Scelta mia.*

### Interfaccia

- Impostazioni: gruppo «Lingue» con la tabella Lingua · Audio · Sottotitoli.
- Pagina video: sezione «Tracce audio e sottotitoli». Due elenchi (presenti / disponibili
  su YouTube) con caselle, pulsante «Scarica selezionate», cestino per quelle presenti.
  Avanzamento con il toast già usato per i download.

## Lasciato al costruttore

- Struttura dei moduli nel core (dove mettere le funzioni sulle lingue, la sonda delle
  tracce, il job).
- Pulizia dei VTT automatici: regole precise.
- Tabella dei codici lingua e nomi.
- Dettagli del master HLS (nomi dei percorsi, `CODECS`, `CHANNELS`).

## Verifica

- Test unitari nel core (`node --test`): scelta delle lingue dalle informazioni yt-dlp,
  priorità creator/automatici, nomi dei file, regole di pulizia.
- Test di vod-stream: master con e senza tracce extra.
- Prova reale su un video doppiato (es. `0e3GPea1Tyg`): download con it audio+sub, menu
  lingua e CC nel browser, «Elimina e ri-scarica», rimozione dalla libreria.
