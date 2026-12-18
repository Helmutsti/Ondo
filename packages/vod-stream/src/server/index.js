// vod-stream — lato server. Vedi README.md per l'integrazione.
//
//   const vod = createVodStream({ resolveFile: async (id) => '/percorso/del/file.mkv', cacheDir: '/tmp/vod' });
//   app.use('/stream', vod.handler);       // Express, Connect, o http.createServer
//
// Rotte servite (sotto il punto di montaggio, con <id> codificato con encodeURIComponent):
//   GET <id>/info.json            tipo del file (per canPlayType), durata, qualità disponibili
//   GET <id>/master.m3u8          playlist HLS principale, una variante per qualità
//   GET <id>/<qualità>/index.m3u8 playlist VOD completa di una qualità
//   GET <id>/<qualità>/<n>.ts     segmento n, prodotto su richiesta se non è in cache
//   GET <id>/audio/index.m3u8     solo l'audio (fuori dal master: l'ABR non deve sceglierlo)
//
// Solo se resolveTracks dà tracce audio extra (altre lingue in file a parte):
//   GET <id>/master.m3u8          con il gruppo audio "aud" e le varianti senza audio
//
// Solo se c'è resolveTracks, anche quando adesso non dà tracce extra (una
// traccia tolta a video aperto non deve rompere la sessione HLS già avviata):
//   GET <id>/master-<qualità>.m3u8 una sola variante (+ il gruppo audio, se c'è) a qualità fissa
//   GET <id>/<qualità>-v/…        video senza audio
//   GET <id>/a-<traccia>/…        solo audio di una traccia ("orig" = quella del file)

import { createHash } from 'node:crypto';
import { createReadStream, existsSync, readdirSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';
import { createProber } from './probe.js';
import { createEncoder } from './encoder.js';
import { masterPlaylist, mediaPlaylist, segmentCount } from './playlists.js';

/** Le qualità predefinite. La prima elencata (nel master) è quella di partenza. */
export const DEFAULT_RENDITIONS = [
  { name: '360p', height: 360, videoBitrate: 900_000, audioBitrate: 96_000 },
  { name: '720p', height: 720, videoBitrate: 3_000_000, audioBitrate: 128_000 },
  { name: '1080p', height: 1080, videoBitrate: 6_000_000, audioBitrate: 160_000 },
  { name: '1440p', height: 1440, videoBitrate: 10_000_000, audioBitrate: 160_000 },
  { name: '2160p', height: 2160, videoBitrate: 18_000_000, audioBitrate: 160_000 }
];

/** Solo audio: niente video da convertire, quindi parte subito e costa poco. */
export const AUDIO_RENDITION = { name: 'audio', audioOnly: true, audioBitrate: 128_000 };

/** L'id della traccia audio del file stesso nel gruppo audio. */
const ORIGINAL_TRACK = 'orig';
// Gli id delle tracce finiscono negli URL e nei nomi delle cartelle di cache.
const TRACK_ID = /^[A-Za-z0-9_-]{1,40}$/;

const even = (n) => Math.max(2, Math.round(n / 2) * 2);

export function createVodStream(options = {}) {
  const {
    resolveFile,
    resolveTracks = null,
    cacheDir,
    ffmpegPath = 'ffmpeg',
    ffprobePath = 'ffprobe',
    segmentSeconds = 4,
    renditions = DEFAULT_RENDITIONS,
    maxHeight = 1080,
    maxFps = 30,
    startRendition = null,
    preset = 'veryfast',
    maxJobs = 3,
    maxCacheBytes = 2 * 1024 ** 3,
    idleTimeoutMs = 60_000,
    maxAheadSeconds = 90,
    segmentTimeoutMs = 45_000,
    cors = false,
    log = () => {}
  } = options;
  if (typeof resolveFile !== 'function') throw new Error('vod-stream: serve resolveFile(id) → percorso del file.');
  if (!cacheDir) throw new Error('vod-stream: serve cacheDir, la cartella dei segmenti convertiti.');

  const probe = createProber(ffprobePath);
  const encoder = createEncoder({
    ffmpegPath, segmentSeconds, maxJobs, idleTimeoutMs, preset, segmentTimeoutMs, maxFps, log,
    maxAheadSegments: Math.max(3, Math.round(maxAheadSeconds / segmentSeconds))
  });

  // Le qualità per QUESTO file: niente sopra la sua risoluzione (ingrandire
  // costa CPU e non aggiunge nulla) né sopra maxHeight. Un file più piccolo
  // della qualità minima ne ha una sola, alla sua altezza.
  function renditionsFor(info) {
    const srcH = info.height || 1080;
    const srcW = info.width || Math.round((srcH * 16) / 9);
    const limit = Math.min(srcH, maxHeight);
    let list = renditions.filter((r) => r.height <= limit);
    if (list.length === 0) list = [{ ...renditions[0], name: `${even(limit)}p`, height: even(limit) }];
    list = list.map((r) => ({ ...r, height: even(r.height), width: even((srcW * r.height) / srcH) }));
    const first = list.find((r) => r.name === startRendition) ?? list[0];
    return [first, ...list.filter((r) => r !== first)];
  }

  // Cartella di cache di un file: dipende da id, dimensione e data di modifica,
  // così un file sostituito non riusa i segmenti del vecchio.
  function cacheDirFor(id, info) {
    const slug = String(id).replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 40);
    const hash = createHash('sha1').update(`${id}\0${info.key}`).digest('hex').slice(0, 12);
    return path.join(cacheDir, `${slug}-${hash}`);
  }

  // Le tracce audio extra di un video, già controllate: solo file che
  // esistono, con un id utilizzabile e non doppio. Qualunque problema qui vale
  // "nessuna traccia extra": la riproduzione dell'originale non deve mai
  // dipendere dalle altre lingue.
  async function extraTracksFor(id) {
    if (typeof resolveTracks !== 'function') return [];
    let raw;
    try {
      raw = await resolveTracks(id);
    } catch (err) {
      log(`vod-stream: tracce audio di ${id} non lette, uso solo l'originale: ${err.message}`);
      return [];
    }
    const seen = new Set([ORIGINAL_TRACK]);
    const out = [];
    for (const t of Array.isArray(raw) ? raw : []) {
      const tid = String(t?.id ?? '');
      if (!TRACK_ID.test(tid) || seen.has(tid)) {
        log(`vod-stream: traccia audio di ${id} ignorata, id non valido o doppio: "${tid}"`);
        continue;
      }
      // Una sola stat, dentro un try: una traccia cancellata proprio adesso
      // non deve far fallire load() e con lui anche l'originale.
      let st;
      try {
        st = statSync(t.file);
      } catch {
        log(`vod-stream: traccia audio "${tid}" di ${id} ignorata, file mancante: ${t.file}`);
        continue;
      }
      seen.add(tid);
      // key: un file di traccia sostituito non riusa i segmenti del vecchio.
      out.push({ id: tid, lang: t.lang || null, label: t.label || tid, file: t.file, key: `${t.file}\0${st.size}:${st.mtimeMs}` });
    }
    return out;
  }

  // Le tracce del gruppo audio: prima quella del file (se ne ha una), poi le
  // extra. Vuoto senza extra: in quel caso tutto resta com'era.
  function audioTracksFor(info, extras) {
    if (extras.length === 0) return [];
    const tracks = info.hasAudio
      ? [{ id: ORIGINAL_TRACK, lang: info.audioLanguage ?? null, label: 'Originale' }, ...extras]
      : extras;
    return tracks.map((t, i) => ({ id: t.id, lang: t.lang, label: t.label, default: i === 0 }));
  }

  async function load(id) {
    const file = await resolveFile(id);
    if (!file || !existsSync(file)) {
      const err = new Error(`Video non trovato: ${id}`);
      err.status = 404;
      throw err;
    }
    const info = await probe(file);
    const extras = await extraTracksFor(id);
    return { file, info, list: renditionsFor(info), dir: cacheDirFor(id, info), extras, audioTracks: audioTracksFor(info, extras) };
  }

  // La rendition dietro il nome di una cartella negli URL, o null. `cacheName`
  // è la sua cartella di cache quando non coincide con il nome.
  // Le cartelle «-v» e «a-orig» restano servite anche quando le tracce extra
  // spariscono a video aperto: il player ha già quegli URL nella sua sessione
  // HLS e senza di loro si fermerebbe. Cambiano forma solo master e info.json.
  function renditionFor(name, { info: i, list, extras }) {
    if (name === AUDIO_RENDITION.name) return i.hasAudio ? AUDIO_RENDITION : null;
    const plain = list.find((r) => r.name === name);
    if (plain) return plain;
    if (typeof resolveTracks !== 'function') return null;
    if (name.endsWith('-v')) {
      const r = list.find((x) => x.name === name.slice(0, -2));
      return r ? { ...r, name, noAudio: true } : null;
    }
    if (!name.startsWith('a-')) return null;
    const tid = name.slice(2);
    // L'audio del file è lo stesso della rendition "audio": stessa conversione, stessa cache.
    if (tid === ORIGINAL_TRACK) return i.hasAudio ? { ...AUDIO_RENDITION, name, cacheName: AUDIO_RENDITION.name } : null;
    const t = extras.find((x) => x.id === tid);
    if (!t) return null;
    const hash = createHash('sha1').update(t.key).digest('hex').slice(0, 8);
    return { ...AUDIO_RENDITION, name, sourceFile: t.file, cacheName: `${name}-${hash}` };
  }

  /** Le informazioni di riproduzione di un video (quelle di <id>/info.json). */
  async function info(id) {
    const { info: i, list, audioTracks } = await load(id);
    return {
      duration: i.duration,
      container: i.container,
      mimeType: i.mimeType,
      videoCodec: i.videoCodec,
      audioCodec: i.audioCodec,
      width: i.width,
      height: i.height,
      fps: i.fps,
      renditions: list.map(({ name, width, height }) => ({ name, width, height })),
      // Relativi a info.json: il client li risolve con new URL(…, infoUrl).
      masterPlaylist: 'master.m3u8',
      audioPlaylist: i.hasAudio ? 'audio/index.m3u8' : null,
      // Le lingue del gruppo audio (playlist in a-<id>/index.m3u8). Vuoto se il
      // video non ha tracce extra.
      audioTracks
    };
  }

  // ── Cache: oltre maxCacheBytes si cancellano le cartelle dei video toccati
  // meno di recente, mai quelle con una conversione in corso.
  function dirSize(dir) {
    let total = 0;
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      total += e.isDirectory() ? dirSize(p) : statSync(p).size;
    }
    return total;
  }
  const cacheTimer = setInterval(() => {
    try {
      if (!existsSync(cacheDir)) return;
      const entries = readdirSync(cacheDir, { withFileTypes: true })
        .filter((e) => e.isDirectory())
        .map((e) => {
          const p = path.join(cacheDir, e.name);
          return { p, size: dirSize(p), mtime: statSync(p).mtimeMs };
        });
      let total = entries.reduce((s, e) => s + e.size, 0);
      if (total <= maxCacheBytes) return;
      entries.sort((a, b) => a.mtime - b.mtime);
      for (const e of entries) {
        if (total <= maxCacheBytes * 0.8) break;
        if (encoder.isActive(e.p)) continue;
        rmSync(e.p, { recursive: true, force: true });
        total -= e.size;
        log(`vod-stream: cache piena, cancellato ${path.basename(e.p)}`);
      }
    } catch (err) {
      log(`vod-stream: pulizia della cache fallita: ${err.message}`);
    }
  }, 60_000);
  cacheTimer.unref();

  // ── HTTP ───────────────────────────────────────────────────────────────────
  function send(res, status, type, body, extra = {}) {
    res.writeHead(status, { 'Content-Type': type, 'Content-Length': Buffer.byteLength(body), ...extra });
    res.end(body);
  }

  async function handler(req, res, next) {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next ? next() : send(res, 405, 'text/plain', 'Metodo non permesso');
    const parts = (req.url ?? '').split('?')[0].split('/').filter(Boolean);
    let decoded;
    try { decoded = parts.map(decodeURIComponent); } catch { return send(res, 400, 'text/plain', 'URL non valido'); }
    const notFound = () => (next ? next() : send(res, 404, 'text/plain', 'Non trovato'));
    const common = cors ? { 'Access-Control-Allow-Origin': '*' } : {};

    // Il client che chiude la connessione (salto nel video, pagina chiusa)
    // smette di aspettare il segmento.
    const abort = new AbortController();
    res.on('close', () => { if (!res.writableFinished) abort.abort(); });

    try {
      if (decoded.length === 2 && decoded[1] === 'info.json') {
        return send(res, 200, 'application/json', JSON.stringify(await info(decoded[0])), { ...common, 'Cache-Control': 'no-cache' });
      }
      // master-<qualità>.m3u8: una qualità fissa che tiene la lingua scelta
      // (anche con l'HLS nativo di Safari, che non lascia scegliere la variante).
      const masterMatch = decoded.length === 2 ? /^master(?:-(.+))?\.m3u8$/.exec(decoded[1]) : null;
      if (masterMatch) {
        const { info: i, list, audioTracks } = await load(decoded[0]);
        let variants = list;
        if (masterMatch[1] !== undefined) {
          variants = typeof resolveTracks === 'function' ? list.filter((r) => r.name === masterMatch[1]) : [];
          if (variants.length === 0) return notFound();
        }
        const outFps = i.fps && i.fps > maxFps + 0.5 ? maxFps : i.fps;
        return send(res, 200, 'application/vnd.apple.mpegurl', masterPlaylist(variants, { hasAudio: i.hasAudio, fps: outFps, audioTracks }), { ...common, 'Cache-Control': 'no-cache' });
      }
      if (decoded.length === 3) {
        const [id, name, leaf] = decoded;
        const loaded = await load(id);
        const { file, info: i, dir } = loaded;
        const rendition = renditionFor(name, loaded);
        if (!rendition) return notFound();
        if (leaf === 'index.m3u8') {
          return send(res, 200, 'application/vnd.apple.mpegurl', mediaPlaylist(i.duration, segmentSeconds), { ...common, 'Cache-Control': 'no-cache' });
        }
        const m = /^(\d+)\.ts$/.exec(leaf);
        if (!m) return notFound();
        const index = Number(m[1]);
        const total = segmentCount(i.duration, segmentSeconds);
        if (index >= total) return notFound();
        const segFile = await encoder.getSegment({
          id, file, info: i, rendition, index, totalSegments: total,
          dir: path.join(dir, rendition.cacheName ?? rendition.name), signal: abort.signal
        });
        const size = statSync(segFile).size;
        res.writeHead(200, { ...common, 'Content-Type': 'video/mp2t', 'Content-Length': size, 'Cache-Control': 'private, max-age=3600' });
        if (req.method === 'HEAD') return res.end();
        return createReadStream(segFile).pipe(res);
      }
      return notFound();
    } catch (err) {
      if (err.code === 'ABORTED' || res.headersSent) return undefined;
      log(`vod-stream: ${req.url} — ${err.message}`);
      return send(res, err.status ?? 500, 'text/plain; charset=utf-8', err.message, common);
    }
  }

  return {
    handler,
    info,
    close() {
      clearInterval(cacheTimer);
      encoder.close();
    },
    /** Per test e diagnosi: la cartella di cache di un video. */
    async cachePath(id) {
      return (await load(id)).dir;
    }
  };
}

