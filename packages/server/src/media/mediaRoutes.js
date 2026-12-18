import express from 'express';
import os from 'node:os';
import path from 'node:path';
import { existsSync } from 'node:fs';
import { getPaths, getVideo, expectedToolNames, scratchRoot } from '@catalog/core';
import { createVodStream } from 'vod-stream';
import { resizedImages } from './imageCache.js';

// I binari di ffmpeg/ffprobe con la stessa precedenza del resto del core:
// quelli in tools/ (o nell'immagine Docker), altrimenti il PATH.
function tool(name) {
  const { ffmpegLocation } = getPaths();
  const bin = expectedToolNames()[name];
  if (ffmpegLocation) {
    const candidate = path.join(ffmpegLocation, bin);
    if (existsSync(candidate)) return candidate;
  }
  return bin;
}

// express.static (pacchetto "send" sotto il cofano) supporta già Range
// requests/ETag out of the box — necessario per il seek nel player <video>.
export function mountMediaRoutes(app) {
  const paths = getPaths();
  app.use('/media/videos', express.static(paths.videosDir));
  // ?w= sceglie una copia ridotta per gli elenchi (media/imageCache.js);
  // senza, l'originale.
  app.use('/media/thumbnails', resizedImages({ baseDir: paths.thumbnailsDir, kind: 'thumbnails', fit: 'width', ffmpegPath: tool('ffmpeg') }), express.static(paths.thumbnailsDir));
  app.use('/media/avatars', resizedImages({ baseDir: paths.avatarsDir, kind: 'avatars', fit: 'short', ffmpegPath: tool('ffmpeg') }), express.static(paths.avatarsDir));

  // Riproduzione su qualunque dispositivo (packages/vod-stream): il browser
  // chiede /media/stream/<id>/info.json e usa il file qui sopra se sa leggerlo,
  // altrimenti l'HLS adattivo convertito al volo da qui. I segmenti vanno
  // nell'area di lavoro locale (svuotata a ogni avvio), mai sul NAS.
  const vod = createVodStream({
    resolveFile: async (id) => {
      try {
        const video = await getVideo(id);
        return video.video?.localPath ? path.join(getPaths().videosDir, video.video.localPath) : null;
      } catch {
        return null;
      }
    },
    // Le altre lingue scaricate accanto al video ("Titolo [id].it.m4a"): il
    // player le cambia da dentro l'HLS. Un file sparito dal disco si salta qui,
    // e un errore del catalogo vale "nessuna traccia" (vod-stream lo registra).
    resolveTracks: async (id) => {
      const video = await getVideo(id);
      const { videosDir } = getPaths();
      return (video.tracks?.audio ?? [])
        // una voce senza file (catalogo scritto a metà) farebbe esplodere path.join
        .filter((t) => typeof t?.file === 'string' && t.file)
        .map((t) => ({ id: t.lang, lang: t.lang, label: t.label, file: path.join(videosDir, t.file) }))
        .filter((t) => existsSync(t.file));
    },
    cacheDir: path.join(scratchRoot() ?? path.join(os.tmpdir(), 'ondo'), 'stream'),
    ffmpegPath: tool('ffmpeg'),
    ffprobePath: tool('ffprobe'),
    log: (m) => console.log(m)
  });
  app.use('/media/stream', vod.handler);
}
