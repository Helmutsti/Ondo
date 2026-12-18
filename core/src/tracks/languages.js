// Lingue delle tracce extra (audio doppiato, sottotitoli): quali scaricare in
// più rispetto al video originale.
//
// È una preferenza dell'APPLICAZIONE, come la qualità (vedi quality.js): vive
// in `config/<app>.json` → `languages: [{ code, audio, subtitles }]`.
import { loadAppConfig, updateAppConfig } from '../appConfig.js';

/** Le lingue proposte nelle impostazioni, nell'ordine in cui si mostrano. */
export const LANGUAGE_CHOICES = [
  'it', 'en', 'es', 'fr', 'de', 'pt', 'ja', 'ko', 'zh', 'ru',
  'ar', 'hi', 'pl', 'tr', 'nl', 'id', 'vi', 'th', 'uk'
];

const displayNames = new Intl.DisplayNames(['it'], { type: 'language' });

/**
 * Il codice principale, minuscolo: YouTube e yt-dlp mescolano `it`, `it-IT`,
 * `zh-Hans`, `en-orig`, ma per noi la lingua è una sola.
 */
export function primaryLang(code) {
  if (typeof code !== 'string') return null;
  const primary = code.trim().split(/[-_]/)[0].toLowerCase();
  return primary || null;
}

/** Il nome in italiano con l'iniziale maiuscola; un codice sconosciuto resta com'è. */
export function languageLabel(lang) {
  let name;
  try {
    name = displayNames.of(lang);
  } catch {
    // Un codice malformato fa lanciare Intl: l'etichetta non deve rompere la UI.
    return lang;
  }
  if (!name || name === lang) return lang;
  return name.charAt(0).toLocaleUpperCase('it') + name.slice(1);
}

/**
 * Ripulisce ciò che arriva da disco o dalla UI: un file di config storto non
 * deve impedire di scaricare, quindi le voci non valide si scartano. Con un
 * codice ripetuto vince la prima voce.
 */
export function parseLanguages(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const code = primaryLang(entry.code);
    if (!code || !/^[a-z]{2,3}$/.test(code) || seen.has(code)) continue;
    seen.add(code);
    out.push({ code, audio: Boolean(entry.audio), subtitles: Boolean(entry.subtitles) });
  }
  return out;
}

export function getLanguages() {
  return parseLanguages(loadAppConfig().languages);
}

export function setLanguages(list) {
  updateAppConfig({ languages: parseLanguages(list) });
  return getLanguages();
}

/** I codici con quel tipo di traccia attivo. */
export function wantedLanguages(kind) {
  return getLanguages().filter((l) => l[kind]).map((l) => l.code);
}
