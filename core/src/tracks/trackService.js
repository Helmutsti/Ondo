import { existsSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import { getPaths } from '../config.js';
import { updateCatalog } from '../catalog/catalogStore.js';
import { DOWNLOAD_STATE } from '../catalog/catalogSchema.js';
import { scanTracks, mergeTrackInfo } from './sidecars.js';

const EMPTY = () => ({ audio: [], subtitles: [] });

// Percorsi (relativi a videosDir) di tutti i file traccia di un video.
export function trackFilesOf(video) {
  const t = video?.tracks;
  return [...(t?.audio ?? []), ...(t?.subtitles ?? [])].map((x) => x.file).filter(Boolean);
}

// Il disco fa fede: rilegge le tracce accanto al video e le riallinea alla
// scheda, tenendo solo ciò che dal file non si vede (etichetta, «automatici»).
// Senza un video scaricato non c'è un nome base da cui cercarle. Ritorna se
// la scheda è cambiata.
export function applyTrackScan(video, videosDir) {
  const rel = video.download === DOWNLOAD_STATE.DOWNLOADED ? video.video?.localPath : null;
  const next = rel ? mergeTrackInfo(scanTracks(videosDir, rel), video.tracks) : EMPTY();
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
