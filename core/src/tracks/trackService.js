import { existsSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import { getPaths } from '../config.js';
import { readCatalog, updateCatalog } from '../catalog/catalogStore.js';
import { readMetadata } from '../catalog/metadataStore.js';
import { resolveVideoInfo } from '../ytdlp/ytdlpWrapper.js';
import { availableAudio, availableSubtitles } from './available.js';
import { DOWNLOAD_STATE } from '../catalog/catalogSchema.js';
import { scanTracks, mergeTrackInfo } from './sidecars.js';

// Percorsi (relativi a videosDir) di tutti i file traccia di un video.
export function trackFilesOf(video) {
  const t = video?.tracks;
  return [...(t?.audio ?? []), ...(t?.subtitles ?? [])].map((x) => x.file).filter(Boolean);
}

// Il disco fa fede: rilegge le tracce accanto al video e le riallinea alla
// scheda, tenendo solo ciò che dal file non si vede (etichetta, «automatici»).
// Un video non scaricato resta com'è: i file delle tracce sono ancora sul
// disco (es. dopo «Elimina e ri-scarica») e al prossimo download devono
// ritrovare label e auto. Ritorna se la scheda è cambiata.
export function applyTrackScan(video, videosDir) {
  const rel = video.download === DOWNLOAD_STATE.DOWNLOADED ? video.video?.localPath : null;
  if (!rel) return false;
  const scan = scanTracks(videosDir, rel);
  // cartella non leggibile adesso: meglio una scheda vecchia che svuotata
  if (!scan) return false;
  const next = mergeTrackInfo(scan, video.tracks);
  // scheda senza `tracks` (catalogo di prima) e nessuna traccia sul disco: non
  // c'è nulla da registrare, e non si segna come modificata ogni scheda
  if (!video.tracks && !next.audio.length && !next.subtitles.length) return false;
  if (JSON.stringify(next) === JSON.stringify(video.tracks ?? null)) return false;
  video.tracks = next;
  return true;
}

// Toglie una traccia: cancella il file e ricorda la lingua in tracksExcluded,
// così il passaggio automatico dei download non la rimette.
export async function removeTrack(videoId, kind, lang) {
  if (kind !== 'audio' && kind !== 'subtitles') {
    throw new Error(`Tipo di traccia non valido: "${kind}" (atteso "audio" o "subtitles")`);
  }
  const paths = getPaths();
  return updateCatalog((catalog) => {
    const video = catalog.videos[videoId];
    if (!video) throw new Error(`Video non trovato nel catalogo: ${videoId}`);
    const list = video.tracks?.[kind] ?? [];
    const track = list.find((t) => t.lang === lang);
    if (!track) throw new Error(`Il video "${videoId}" non ha una traccia ${kind === 'audio' ? 'audio' : 'di sottotitoli'} "${lang}"`);

    const abs = path.join(paths.videosDir, track.file);
    if (existsSync(abs)) unlinkSync(abs);

    video.tracks = { ...video.tracks, [kind]: list.filter((t) => t.lang !== lang) };
    const excluded = { audio: [], subtitles: [], ...video.tracksExcluded };
    if (!excluded[kind].includes(lang)) excluded[kind] = [...excluded[kind], lang];
    video.tracksExcluded = excluded;
    video.updatedAt = new Date().toISOString();
    return video;
  });
}

// Cosa si può aggiungere a un video: ciò che YouTube offre adesso (`live: true`)
// oppure, se non risponde, quanto si ricava dai metadati salvati. Quelli non
// hanno `automatic_captions`, quindi nel ripiego mancano i sottotitoli
// automatici: va bene, l'elenco è solo un po' più corto.
export async function getTrackOptions(videoId) {
  const video = (await readCatalog()).videos[videoId];
  if (!video) throw new Error(`Video non trovato nel catalogo: ${videoId}`);
  const present = video.tracks ?? { audio: [], subtitles: [] };
  const excluded = video.tracksExcluded ?? { audio: [], subtitles: [] };
  try {
    const { availableTracks } = await resolveVideoInfo(video.webpageUrl);
    return { present, excluded, available: availableTracks, live: true };
  } catch {
    const info = await readMetadata(videoId);
    const available = info
      ? { audio: availableAudio(info), subtitles: availableSubtitles(info) }
      : { audio: [], subtitles: [] };
    return { present, excluded, available, live: false };
  }
}
