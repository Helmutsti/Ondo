// File traccia accanto al video: «<base>.<lingua>.<ext>». Il disco fa fede:
// l'elenco delle tracce si ricava da qui, il catalogo conserva solo ciò che
// sul disco non si vede (etichetta, sottotitoli automatici).
import { readdirSync } from 'node:fs';
import { dirname, basename, extname, join } from 'node:path';
import { languageLabel } from './languages.js';

export const TRACK_FILE_RE = /\.([a-z]{2,3})\.(m4a|opus|vtt)$/i;

export function isTrackFile(name) {
  return TRACK_FILE_RE.test(name);
}

// 'Ch/Titolo [id].mp4' + it + m4a → 'Ch/Titolo [id].it.m4a' (separatore '/',
// come video.localPath, così il percorso resta uguale su ogni sistema).
// Il codice lingua finisce nel nome di un file e arriva anche da dati esterni
// (YouTube, corpo HTTP): solo 2-3 lettere minuscole, mai separatori di percorso.
export const LANG_CODE_RE = /^[a-z]{2,3}$/;
const TRACK_EXTS = ['m4a', 'opus', 'vtt'];

export function assertLanguageCodes(list, what = 'lingue') {
  for (const l of list) {
    if (typeof l !== 'string' || !LANG_CODE_RE.test(l)) {
      throw new Error(`Codice lingua non valido in ${what}: "${l}" (attese 2-3 lettere minuscole, come "it")`);
    }
  }
}

export function trackRelPath(videoRel, lang, ext) {
  if (!LANG_CODE_RE.test(lang)) throw new Error(`Codice lingua non valido: "${lang}"`);
  if (!TRACK_EXTS.includes(ext)) throw new Error(`Estensione di traccia non valida: "${ext}"`);
  return videoRel.slice(0, videoRel.length - extname(videoRel).length) + `.${lang}.${ext}`;
}

// Ritorna null se la cartella non si legge: su un disco condiviso con Docker
// un ENOENT passeggero capita (vedi walkFiles in ytdlpWrapper.js), e
// scambiarlo per «nessuna traccia» farebbe sparire le tracce dal catalogo.
// Chi deve solo elencare usa `?? EMPTY_SCAN`; chi riallinea il catalogo salta.
export const EMPTY_SCAN = Object.freeze({ audio: Object.freeze([]), subtitles: Object.freeze([]) });

export function scanTracks(videosDir, videoRel) {
  const out = { audio: [], subtitles: [] };
  const rel = videoRel.replace(/\\/g, '/');
  const slash = rel.lastIndexOf('/');
  const folder = slash >= 0 ? rel.slice(0, slash) : '';
  const base = basename(rel, extname(rel));
  let names;
  try {
    names = readdirSync(join(videosDir, folder));
  } catch {
    return null; // cartella sparita o illeggibile: non si sa, non «nessuna»
  }
  for (const name of names) {
    // ._* sono i file AppleDouble che macOS lascia su volumi esterni
    if (name.startsWith('._') || !name.startsWith(base + '.')) continue;
    const m = TRACK_FILE_RE.exec(name);
    // il nome deve essere esattamente <base>.<lingua>.<ext>, altrimenti
    // «A.it.m4a» verrebbe attribuito anche al video «A.it»
    if (!m || name.length !== base.length + 1 + m[1].length + 1 + m[2].length) continue;
    const entry = { lang: m[1].toLowerCase(), file: folder ? `${folder}/${name}` : name };
    (m[2].toLowerCase() === 'vtt' ? out.subtitles : out.audio).push(entry);
  }
  const byLang = (a, b) => a.lang.localeCompare(b.lang);
  out.audio.sort(byLang);
  out.subtitles.sort(byLang);
  return out;
}

// Unisce la scansione del disco con quanto già nel catalogo: l'unico dato che
// non si ricava dal file è se i sottotitoli sono automatici.
export function mergeTrackInfo(scan, previous) {
  const prevSubs = previous?.subtitles || [];
  return {
    audio: scan.audio.map(a => ({
      lang: a.lang,
      file: a.file,
      label: languageLabel(a.lang),
      codec: a.file.toLowerCase().endsWith('.opus') ? 'opus' : 'aac'
    })),
    subtitles: scan.subtitles.map(s => {
      const auto = prevSubs.find(p => p.lang === s.lang)?.auto === true;
      return {
        lang: s.lang,
        file: s.file,
        label: languageLabel(s.lang) + (auto ? ' (automatici)' : ''),
        auto
      };
    })
  };
}
