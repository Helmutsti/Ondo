// Sottotitoli del player: la lingua scelta vale anche per i video successivi,
// come la qualità. Solo localStorage; assente = spenti.
const SUBTITLE_KEY = 'ondo.subtitleLang';

export function loadSubtitlePref() {
  try { return localStorage.getItem(SUBTITLE_KEY) || null; } catch { return null; }
}

export function saveSubtitlePref(lang) {
  try {
    if (lang) localStorage.setItem(SUBTITLE_KEY, lang);
    else localStorage.removeItem(SUBTITLE_KEY);
  } catch { /* modalità privata: vale finché resta aperta la scheda */ }
}

// Lingua da mostrare all'apertura di un video: quella preferita, se il video
// la ha; altrimenti spenti (non si ripiega su un'altra lingua: chi vuole i
// sottotitoli in italiano non li vuole in inglese senza chiederlo).
export function pickSubtitleLang(subtitles, preferred) {
  if (!preferred || !Array.isArray(subtitles)) return null;
  return subtitles.some((s) => s.lang === preferred) ? preferred : null;
}
