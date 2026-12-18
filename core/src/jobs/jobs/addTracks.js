import { readCatalog, updateCatalog } from '../../catalog/catalogStore.js';
import { DOWNLOAD_STATE } from '../../catalog/catalogSchema.js';
import { readMetadata } from '../../catalog/metadataStore.js';
import { getPaths } from '../../config.js';
import { resolveVideoInfo } from '../../ytdlp/ytdlpWrapper.js';
import { scanTracks, assertLanguageCodes, EMPTY_SCAN } from '../../tracks/sidecars.js';
import { planTracks, fetchTracks, tracksAfterFetch } from '../../tracks/fetchTracks.js';

const isLangList = (v) => Array.isArray(v) && v.every((l) => typeof l === 'string' && l);

// Aggiunge a mano audio e sottotitoli a un video già scaricato. Qui l'utente
// chiede lingue precise, quindi a differenza del passaggio automatico un
// fallimento totale è un errore del job (e le lingue che non vanno si leggono
// nel log). `deps` (resolveInfo, run) sostituisce YouTube e yt-dlp solo nei test.
export async function addTracksJob(params, { log, progress, signal }, { resolveInfo = resolveVideoInfo, run } = {}) {
  const { videoId } = params ?? {};
  if (!videoId) throw new Error('addTracks richiede il parametro "videoId"');
  const audio = params.audio ?? [];
  const subtitles = params.subtitles ?? [];
  if (!isLangList(audio) || !isLangList(subtitles)) {
    throw new Error('addTracks: "audio" e "subtitles" devono essere un elenco di codici lingua');
  }
  assertLanguageCodes(audio, 'audio');
  assertLanguageCodes(subtitles, 'sottotitoli');
  if (!audio.length && !subtitles.length) {
    throw new Error('addTracks richiede almeno una lingua, audio o sottotitoli');
  }

  const catalog = await readCatalog();
  const video = catalog.videos[videoId];
  if (!video) throw new Error(`Video non trovato nel catalogo: ${videoId}`);
  const videoRel = video.video?.localPath;
  if (video.download !== DOWNLOAD_STATE.DOWNLOADED || !videoRel) {
    throw new Error(`Il video ${videoId} non è scaricato: le tracce si aggiungono solo a un video già in libreria.`);
  }
  log(`--- ${videoId}: ${video.title ?? '(titolo sconosciuto)'} ---`);

  // Ciò che YouTube offre adesso; se non risponde si ripiega sui metadati
  // salvati (senza `automatic_captions`: solo audio e sottotitoli del creator).
  let info;
  try {
    info = (await resolveInfo(video.webpageUrl)).raw;
  } catch (err) {
    if (signal?.aborted) throw err;
    log(`⚠ YouTube non risponde (${err?.message ?? err}): uso i metadati salvati.`);
    info = await readMetadata(videoId);
    if (!info) throw new Error(`Impossibile leggere ciò che YouTube offre per ${videoId} e non ci sono metadati salvati.`);
  }

  // L'utente le vuole esplicitamente: non sono più «tolte».
  await updateCatalog((cat) => {
    const v = cat.videos[videoId];
    if (!v) return;
    const prev = { audio: [], subtitles: [], ...v.tracksExcluded };
    v.tracksExcluded = {
      audio: prev.audio.filter((l) => !audio.includes(l)),
      subtitles: prev.subtitles.filter((l) => !subtitles.includes(l))
    };
  });

  const paths = getPaths();
  const scan = scanTracks(paths.videosDir, videoRel) ?? EMPTY_SCAN;
  const plan = planTracks({
    info,
    have: { audio: scan.audio.map((t) => t.lang), subtitles: scan.subtitles.map((t) => t.lang) },
    wantAudio: audio,
    wantSubtitles: subtitles,
    excluded: { audio: [], subtitles: [] }
  });
  if (!plan.audio.length && !plan.subtitles.length) {
    log('Nessuna traccia da scaricare: le lingue richieste ci sono già o YouTube non le offre.');
    return { added: { audio: [], subtitles: [] }, failed: [] };
  }

  let added = { audio: [], subtitles: [] };
  let failed = [];
  try {
    ({ added, failed } = await fetchTracks({
      paths, url: video.webpageUrl, videoRel, plan, onLog: log, onProgress: progress, signal,
      ...(run && { run })
    }));
  } catch (err) {
    // interruzione: fetchTracks dice cosa era già finito (vedi err.added)
    if (err?.added) added = err.added;
    throw err;
  } finally {
    // Si registra quanto è arrivato anche se qualcosa è fallito o l'utente ha
    // fermato il job: altrimenti le tracce finite resterebbero invisibili fino
    // al prossimo riavvio, e senza il flag «automatici».
    await updateCatalog((cat) => {
      const v = cat.videos[videoId];
      if (!v) return;
      v.tracks = tracksAfterFetch(paths.videosDir, videoRel, v.tracks, added);
      v.updatedAt = new Date().toISOString();
    });
  }
  for (const f of failed) {
    log(`⚠ Traccia ${f.kind === 'audio' ? 'audio' : 'sottotitoli'} ${f.lang} non scaricata: ${f.error}`);
  }

  const total = added.audio.length + added.subtitles.length;
  if (!total) throw new Error('Nessuna traccia scaricata: ' + failed.map((f) => `${f.lang} (${f.error})`).join('; '));
  log(`✔ ${videoId}: ${total} tracce aggiunte.`);
  return { added, failed };
}
