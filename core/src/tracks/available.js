// Cosa offre YouTube per un video: le lingue audio e i sottotitoli che si
// leggono dal JSON di yt-dlp (`-J`), senza altre richieste di rete.
import { primaryLang, languageLabel } from './languages.js';

/** I formati solo audio. Nei video doppiati `acodec` può mancare: conta `vcodec`. */
function audioFormats(info) {
  const formats = Array.isArray(info?.formats) ? info.formats : [];
  return formats.filter((f) => f && f.vcodec === 'none' && f.acodec !== 'none');
}

// Il DRC (compressione dinamica) è la stessa traccia ricompressa: non è una lingua.
const isDrc = (f) => /drc/i.test(f.format_id || '');

const isOriginalFormat = (f) =>
  (typeof f.language_preference === 'number' && f.language_preference >= 10) ||
  /original/i.test(f.format_note || '');

/** La lingua parlata del video: la traccia segnata «original», altrimenti il campo `language`. */
export function originalAudioLang(info) {
  const original = audioFormats(info).find((f) => !isDrc(f) && isOriginalFormat(f) && f.language);
  return primaryLang(original?.language) ?? primaryLang(info?.language);
}

/**
 * Le lingue audio disponibili, una per lingua principale. `code` è il
 * `language` esatto del formato (serve al selettore di yt-dlp), `null` quando
 * il video ha una sola traccia senza lingua dichiarata.
 */
export function availableAudio(info) {
  const originalLang = originalAudioLang(info);
  const byLang = new Map();
  for (const f of audioFormats(info)) {
    if (isDrc(f)) continue;
    const lang = f.language ? primaryLang(f.language) : originalLang;
    if (!lang) continue;
    const code = f.language || null;
    const prev = byLang.get(lang);
    // A parità di lingua si preferisce m4a: è l'unico che si salva senza ricodificare.
    if (!prev || (prev.ext !== 'm4a' && f.ext === 'm4a')) byLang.set(lang, { code, ext: f.ext });
  }
  return [...byLang]
    .map(([lang, { code }]) => ({ lang, code, label: languageLabel(lang), original: lang === originalLang }))
    .sort((a, b) => (b.original - a.original) || a.label.localeCompare(b.label, 'it'));
}

function findKey(table, lang) {
  return Object.keys(table || {}).find((k) => k !== 'live_chat' && primaryLang(k) === lang);
}

/**
 * Il sottotitolo da scaricare per una lingua: prima quello del creator, poi
 * l'automatico. Nella lingua originale la trascrizione `-orig` è quella
 * fedele; nelle altre l'automatico è una traduzione e il codice è esatto.
 */
export function pickSubtitle(info, lang) {
  const creator = findKey(info?.subtitles, lang);
  if (creator) return { code: creator, auto: false };
  const auto = info?.automatic_captions || {};
  const candidates = lang === originalAudioLang(info) ? [`${lang}-orig`, lang] : [lang];
  let code = candidates.find((c) => Object.hasOwn(auto, c));
  // Lingue con varianti (`zh-Hans`, `zh-Hant`): senza il codice esatto vale la
  // prima variante, tranne `-orig` che è la trascrizione, non una traduzione.
  if (!code && lang !== originalAudioLang(info)) {
    code = Object.keys(auto).find((k) => primaryLang(k) === lang && !k.endsWith('-orig'));
  }
  return code ? { code, auto: true } : null;
}

/** Tutte le lingue con un sottotitolo scaricabile, quelle del creator per prime. */
export function availableSubtitles(info) {
  const langs = new Set();
  for (const table of [info?.subtitles, info?.automatic_captions]) {
    for (const k of Object.keys(table || {})) {
      if (k !== 'live_chat') langs.add(primaryLang(k));
    }
  }
  const out = [];
  for (const lang of langs) {
    const pick = lang && pickSubtitle(info, lang);
    if (pick) out.push({ lang, label: languageLabel(lang), auto: pick.auto });
  }
  return out.sort((a, b) => (a.auto - b.auto) || a.label.localeCompare(b.label, 'it'));
}
