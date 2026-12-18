// Scarica le tracce extra (audio doppiato, sottotitoli) accanto a un video già
// in libreria. Ogni traccia è un'invocazione di yt-dlp a sé: una lingua che
// fallisce non deve portarsi dietro le altre, né il video.
import { existsSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { runYtdlp, baseYtdlpArgs } from '../ytdlp/ytdlpWrapper.js';
import { readCatalog } from '../catalog/catalogStore.js';
import { wantedLanguages } from './languages.js';
import { originalAudioLang, availableAudio, pickSubtitle } from './available.js';
import { trackRelPath, scanTracks, mergeTrackInfo, LANG_CODE_RE, EMPTY_SCAN } from './sidecars.js';
import { cleanAutoVtt } from './vtt.js';

/**
 * Il selettore della lingua audio. Il DRC è la stessa traccia ricompressa, mai
 * quella che si vuole; m4a prima perché si salva così com'è, altrimenti l'opus
 * del webm (estratto senza ricodifica, vedi fetchTracks).
 */
export function audioTrackSelector(code) {
  return `ba[language=${code}][format_id!*=drc][ext=m4a]/ba[language=${code}][format_id!*=drc]`;
}

/**
 * Un solo tipo di sottotitolo per volta: con entrambi i flag yt-dlp potrebbe
 * prendere l'automatico anche dove esiste quello del creator.
 */
export function subtitleArgs({ code, auto }) {
  return ['--skip-download', auto ? '--write-auto-subs' : '--write-subs', '--sub-langs', code, '--sub-format', 'vtt'];
}

/**
 * Cosa scaricare davvero: le lingue volute, meno quelle già sul disco, quelle
 * che l'utente ha tolto e quelle che YouTube non offre. L'audio nella lingua
 * originale è già dentro il video.
 */
export function planTracks({ info, have, wantAudio, wantSubtitles, excluded }) {
  const skip = (kind, lang) => have?.[kind]?.includes(lang) || excluded?.[kind]?.includes(lang);
  const original = originalAudioLang(info);
  const audioByLang = new Map(availableAudio(info).map((a) => [a.lang, a]));

  // il codice finisce nel nome di un file: ciò che non è 2-3 lettere si scarta
  const valid = (lang) => LANG_CODE_RE.test(lang);
  const audio = [];
  for (const lang of wantAudio.filter(valid)) {
    const found = audioByLang.get(lang);
    if (lang === original || skip('audio', lang) || !found?.code) continue;
    audio.push({ lang, code: found.code });
  }

  const subtitles = [];
  for (const lang of wantSubtitles.filter(valid)) {
    if (skip('subtitles', lang)) continue;
    const pick = pickSubtitle(info, lang);
    if (pick) subtitles.push({ lang, code: pick.code, auto: pick.auto });
  }
  return { audio, subtitles };
}

// Nei template di yt-dlp `%` introduce un campo: nel nome letterale del video
// (un titolo come «Sconto 100%») va raddoppiato.
const escapeTemplate = (s) => s.replace(/%/g, '%%');

/**
 * Scarica le voci del piano. Ognuna passa da un file temporaneo
 * `<base>.<lingua>.__tmp.*` nella cartella del video e solo a lavoro finito
 * prende il nome definitivo: un file a metà non viene mai scambiato per una
 * traccia buona dalla scansione del disco.
 */
export async function fetchTracks({ paths, url, videoRel, plan, onLog = () => {}, onProgress = () => {}, signal, run = runYtdlp, retryDelayMs = 15000 }) {
  const absVideo = path.join(paths.videosDir, videoRel);
  const dir = path.dirname(absVideo);
  const base = path.basename(absVideo, path.extname(absVideo));
  const added = { audio: [], subtitles: [] };
  const failed = [];

  const tmpPrefix = (lang) => `${base}.${lang}.__tmp.`;
  const tmpFiles = (lang) => {
    let names = [];
    try { names = readdirSync(dir); } catch { /* cartella sparita: niente da pulire */ }
    return names.filter((n) => (lang ? n.startsWith(tmpPrefix(lang)) : n.startsWith(`${base}.`) && n.includes('.__tmp.')));
  };
  const removeTmp = (lang) => {
    for (const n of tmpFiles(lang)) {
      try { unlinkSync(path.join(dir, n)); } catch { /* best-effort */ }
    }
  };

  // Come il download del video: prima senza cookie (più affidabile per i
  // contenuti pubblici), poi con i cookie se ci sono. Si puliscono solo i
  // propri temporanei: cleanupFailedDownloadArtifacts toglierebbe anche i file
  // del video.
  const runWithCookieFallback = async (lang, buildArgs) => {
    try {
      await run(paths, buildArgs({ useCookies: false }), { onLog, onProgress, signal });
    } catch (firstErr) {
      if (signal?.aborted || !paths.cookiesPath) throw firstErr;
      onLog('Primo tentativo (senza cookie) fallito, riprovo con i cookie...');
      removeTmp(lang);
      await run(paths, buildArgs({ useCookies: true }), { onLog, onProgress, signal });
    }
  };

  const template = (lang) => escapeTemplate(path.join(dir, tmpPrefix(lang))) + '%(ext)s';

  const downloadAudio = async ({ lang, code }) => {
    await runWithCookieFallback(lang, ({ useCookies }) => [
      ...baseYtdlpArgs(paths, url, { useCookies }),
      '-f', audioTrackSelector(code),
      // m4a resta m4a; l'opus del webm esce in .opus copiando il flusso (yt-dlp
      // ricodifica solo se il codec non è già quello chiesto).
      '-x', '--audio-format', 'm4a>m4a/opus',
      '-o', template(lang),
      url
    ]);
    const file = tmpFiles(lang).find((n) => /\.(m4a|opus)$/i.test(n));
    if (!file) throw new Error(`file audio non trovato dopo il download (${tmpFiles(lang).join(', ') || 'nessuno'})`);
    const ext = path.extname(file).slice(1).toLowerCase();
    renameSync(path.join(dir, file), path.join(paths.videosDir, trackRelPath(videoRel, lang, ext)));
  };

  const downloadSubtitle = async ({ lang, code, auto }) => {
    await runWithCookieFallback(lang, ({ useCookies }) => [
      ...baseYtdlpArgs(paths, url, { useCookies }),
      ...subtitleArgs({ code, auto }),
      '-o', template(lang),
      url
    ]);
    // yt-dlp inserisce il codice prima dell'estensione: «<tmp>.en-orig.vtt».
    const file = tmpFiles(lang).find((n) => n.toLowerCase().endsWith('.vtt'));
    if (!file) throw new Error('sottotitolo non trovato dopo il download');
    const tmpAbs = path.join(dir, file);
    const text = readFileSync(tmpAbs, 'utf8');
    writeFileSync(path.join(paths.videosDir, trackRelPath(videoRel, lang, 'vtt')), auto ? cleanAutoVtt(text) : text);
    unlinkSync(tmpAbs);
  };

  const steps = [
    ...plan.audio.map((item) => ({ kind: 'audio', item, label: 'audio', fn: downloadAudio })),
    ...plan.subtitles.map((item) => ({ kind: 'subtitles', item, label: 'sottotitoli', fn: downloadSubtitle }))
  ];
  for (const { kind, item, label, fn } of steps) {
    onLog(`Scarico la traccia ${label} ${item.lang}...`);
    try {
      try {
        await fn(item);
      } catch (err) {
        // YouTube risponde 429 alle traduzioni automatiche quando se ne
        // chiedono parecchie di fila: dopo una pausa di solito passano. Un solo
        // nuovo tentativo, e la pausa si interrompe con il resto.
        if (kind !== 'subtitles' || signal?.aborted || !/429/.test(err?.message ?? '')) throw err;
        removeTmp(item.lang);
        onLog(`YouTube chiede di rallentare (429): riprovo i sottotitoli ${item.lang} tra ${Math.round(retryDelayMs / 1000)} s...`);
        await sleep(retryDelayMs, undefined, { signal });
        await fn(item);
      }
      if (kind === 'audio') added.audio.push(item.lang);
      else added.subtitles.push({ lang: item.lang, auto: Boolean(item.auto) });
    } catch (err) {
      removeTmp(item.lang);
      if (signal?.aborted) {
        removeTmp(null);
        // chi registra le tracce nel catalogo deve sapere quali sono finite
        // prima dello stop: dal disco non si vede se un sottotitolo è automatico
        if (err && typeof err === 'object') err.added = added;
        throw err;
      }
      failed.push({ kind, lang: item.lang, error: err?.message ?? String(err) });
    }
  }
  return { added, failed };
}

/**
 * Le tracce dopo un download: il disco dice quali ci sono, il catalogo (più
 * quanto appena scaricato) dice quali sottotitoli sono automatici.
 */
export function tracksAfterFetch(videosDir, videoRel, previousTracks, added) {
  const fresh = added?.subtitles ?? [];
  const previous = {
    ...previousTracks,
    subtitles: [
      ...(previousTracks?.subtitles ?? []).filter((s) => !fresh.some((f) => f.lang === s.lang)),
      ...fresh
    ]
  };
  return mergeTrackInfo(scanTracks(videosDir, videoRel) ?? EMPTY_SCAN, previous);
}

/**
 * Le tracce di un video riscaricato con un titolo diverso (es. «Elimina e
 * ri-scarica» dopo un cambio di titolo su YouTube) hanno ancora il vecchio
 * nome: la scansione, che cerca per nome, non le vedrebbe più e resterebbero
 * orfane. Si portano sul nome nuovo; se lì c'è già un file, vince quello.
 */
export function renameTracksToVideo(videosDir, videoRel, previousTracks, onLog = () => {}) {
  for (const t of [...(previousTracks?.audio ?? []), ...(previousTracks?.subtitles ?? [])]) {
    if (!t?.file || !LANG_CODE_RE.test(t.lang ?? '')) continue;
    const ext = path.extname(t.file).slice(1).toLowerCase();
    let to;
    try { to = trackRelPath(videoRel, t.lang, ext); } catch { continue; }
    if (to === t.file) continue;
    const fromAbs = path.join(videosDir, t.file);
    const toAbs = path.join(videosDir, to);
    if (!existsSync(fromAbs) || existsSync(toAbs)) continue;
    try {
      renameSync(fromAbs, toAbs);
    } catch (err) {
      onLog(`⚠ Traccia ${t.file} non rinominata: ${err?.message ?? String(err)}`);
    }
  }
}

/**
 * Il passaggio automatico dopo ogni download: le lingue attive che mancano.
 * Non fa mai fallire il download del video: ogni problema è un avviso nel
 * log. Solo l'interruzione manuale risale.
 */
export async function addTracksAfterDownload(paths, { videoId, url, videoRel, info, onLog = () => {}, signal },
  { readCatalogFn = readCatalog, wanted = wantedLanguages, run, retryDelayMs } = {}) {
  let previous;
  let added = { audio: [], subtitles: [] };
  try {
    const catalog = await readCatalogFn();
    const video = catalog?.videos?.[videoId];
    previous = video?.tracks;
    renameTracksToVideo(paths.videosDir, videoRel, previous, onLog);
    const excluded = video?.tracksExcluded ?? { audio: [], subtitles: [] };
    const scan = scanTracks(paths.videosDir, videoRel) ?? EMPTY_SCAN;
    const have = { audio: scan.audio.map((t) => t.lang), subtitles: scan.subtitles.map((t) => t.lang) };
    const plan = planTracks({
      info,
      have,
      wantAudio: wanted('audio'),
      wantSubtitles: wanted('subtitles'),
      excluded
    });
    if (plan.audio.length || plan.subtitles.length) {
      // Niente onProgress del video: la barra, già al 100%, tornerebbe a zero
      // per ogni traccia.
      const res = await fetchTracks({
        paths, url, videoRel, plan, onLog, signal,
        ...(run && { run }), ...(retryDelayMs !== undefined && { retryDelayMs })
      });
      added = res.added;
      for (const f of res.failed) {
        onLog(`⚠ Traccia ${f.kind === 'audio' ? 'audio' : 'sottotitoli'} ${f.lang} non scaricata: ${f.error}`);
      }
    }
  } catch (err) {
    if (signal?.aborted) throw err;
    onLog(`⚠ Tracce non scaricate: ${err?.message ?? String(err)}`);
  }
  return tracksAfterFetch(paths.videosDir, videoRel, previous, added);
}

/**
 * Il passo delle tracce dentro downloadVideo. Qui il video è già finito nella
 * libreria e i suoi metadati salvati: un'interruzione arrivata adesso ferma le
 * tracce ma non deve buttare il video (il job lo rimetterebbe «da scaricare» e
 * lo riscaricherebbe da capo). Si registrano le tracce che sono sul disco.
 */
export async function runTrackStep(paths, opts, deps = {}) {
  try {
    return await addTracksAfterDownload(paths, opts, deps);
  } catch (err) {
    if (!opts.signal?.aborted) throw err; // addTracksAfterDownload non lancia altro
    (opts.onLog ?? (() => {}))('■ Tracce interrotte: il video resta scaricato.');
    let previous;
    try {
      previous = (await (deps.readCatalogFn ?? readCatalog)())?.videos?.[opts.videoId]?.tracks;
    } catch { /* senza catalogo si perde solo il flag «automatici» */ }
    // err.added: le tracce finite prima dello stop (vedi fetchTracks)
    return tracksAfterFetch(paths.videosDir, opts.videoRel, previous, err?.added ?? { audio: [], subtitles: [] });
  }
}
