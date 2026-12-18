// vod-stream — lato browser. Nessuna dipendenza: hls.js si passa da fuori
// (loadHls), e serve solo dove HLS non è nativo (Chrome/Firefox/Android) E il
// file originale non si può riprodurre.
//
//   const player = await attachVideo(videoEl, {
//     infoUrl: '/stream/abc123/info.json',
//     directUrl: '/media/abc123.mkv',
//     loadHls: () => import('hls.js').then((m) => m.default),
//   });
//   ...
//   player.destroy();

const HLS_MIME = 'application/vnd.apple.mpegurl';
// L'id che il server dà all'audio del file nel gruppo delle lingue.
const ORIGINAL_TRACK = 'orig';

/**
 * Il file originale va bene così com'è su questo browser?
 * - MKV con HLS nativo (Safari, iPhone): no — Safari non apre gli MKV, qualunque
 *   codec contengano, e canPlayType non lo dice in modo affidabile.
 * - MKV altrove (Chrome, Firefox): sì — li leggono, anche se canPlayType
 *   risponde "" per video/x-matroska. Se poi non va, c'è il ripiego su errore.
 * - Tutto il resto: lo dice canPlayType con il tipo completo (codec compresi).
 */
export function canPlayDirect(video, info) {
  if (!info?.mimeType) return true;
  const nativeHls = video.canPlayType(HLS_MIME) !== '';
  if (info.container === 'video/x-matroska') return !nativeHls;
  return video.canPlayType(info.mimeType) !== '';
}

// ── Le decisioni del player, senza DOM (si provano in test/client-audio.test.js).
// Il contesto `c` che ricevono:
//   directUrl, directBroken   il file originale e se ha già dato errore
//   directPlayable            il browser lo legge (o non c'è HLS a cui ripiegare)
//   preferHls, hlsPossible    HLS chiesto da chi usa il player / disponibile qui
//   masterUrl, audioUrl       URL assoluti di master.m3u8 e audio/index.m3u8 (o null)
//   renditions                i nomi delle qualità HLS ('360p', …)
//   audioTracks, audioTrack   le lingue di info.json e l'id di quella scelta

// L'audio scelto è quello del file? Solo allora il file originale va bene:
// con un'altra lingua serve l'HLS, che porta la traccia a parte.
const originalAudio = (c) => c.audioTracks.length === 0 || c.audioTrack === ORIGINAL_TRACK;

/**
 * Quale sorgente caricare per una qualità: `{ mode: 'direct'|'hls', url, quality }`
 * (quality è quella ottenuta davvero, 'auto' se la richiesta non si può
 * soddisfare), o null se non c'è niente da riprodurre.
 * Con le lingue una qualità fissa usa master-<q>.m3u8 e non <q>/index.m3u8:
 * quest'ultima ha l'audio del file, l'altra il gruppo delle lingue.
 */
export function chooseSource(quality, c) {
  const grouped = c.audioTracks.length > 0;
  const fileOk = originalAudio(c) && !!c.directUrl && !c.directBroken;
  const hls = (url, q) => ({ mode: 'hls', url, quality: q });
  const direct = (q) => ({ mode: 'direct', url: c.directUrl, quality: q });

  if (quality === 'original' && fileOk) return direct('original');
  if (quality === 'audio' && (c.audioUrl || grouped) && c.hlsPossible) {
    return hls(grouped ? new URL(`a-${encodeURIComponent(c.audioTrack)}/index.m3u8`, c.masterUrl).href : c.audioUrl, 'audio');
  }
  if (c.renditions.includes(quality) && c.masterUrl && c.hlsPossible) {
    const rel = grouped ? `master-${encodeURIComponent(quality)}.m3u8` : `${encodeURIComponent(quality)}/index.m3u8`;
    return hls(new URL(rel, c.masterUrl).href, quality);
  }
  if (!c.preferHls && fileOk && c.directPlayable) return direct('auto');
  if (c.masterUrl) return hls(c.masterUrl, 'auto');
  if (c.directUrl) return direct('auto');
  return null;
}

/** Le qualità da offrire, nell'ordine da mostrare. Mai 'original' con una lingua che il file non ha. */
export function listQualities(c) {
  const list = ['auto'];
  if (originalAudio(c) && c.directUrl && !c.directBroken && c.directPlayable) list.push('original');
  if (c.masterUrl && c.hlsPossible) list.push(...[...c.renditions].sort((a, b) => parseInt(b, 10) - parseInt(a, 10)));
  if ((c.audioUrl || c.audioTracks.length > 0) && c.hlsPossible) list.push('audio');
  return list;
}

/**
 * Si può usare l'HLS nativo? Senza lingue sì, dove c'è. Con le lingue serve
 * anche video.audioTracks: Chrome e Brave recenti leggono l'HLS da soli ma
 * non hanno quell'API, e suonerebbero sempre la traccia predefinita. Lì si
 * passa a hls.js; se manca anche quello, resta il nativo (con la sua lingua).
 */
export function canUseNativeHls({ grouped, nativeHls, hasAudioTrackApi, hasLoadHls }) {
  if (!nativeHls) return false;
  return !grouped || hasAudioTrackApi || !hasLoadHls;
}

/**
 * La posizione, tra le tracce audio del player (`{ name, lang }`: hls.js le
 * dà così, quelle di Safari si adattano da label/language), della lingua `id`
 * di info.json; -1 se non c'è. Il nome è il NAME del master, quindi il label;
 * la lingua può mancare, e se i nomi non bastano vale l'ordine del master,
 * che è quello di info.json.
 */
export function findTrackIndex(playerTracks, audioTracks, id) {
  const t = audioTracks.find((x) => x.id === id);
  if (!t) return -1;
  const lang = (s) => (s ?? '').toLowerCase();
  let i = playerTracks.findIndex((p) => p.name === t.label && lang(p.lang) === lang(t.lang));
  if (i < 0 && playerTracks.filter((p) => p.name === t.label).length === 1) i = playerTracks.findIndex((p) => p.name === t.label);
  if (i < 0 && playerTracks.length === audioTracks.length) i = audioTracks.indexOf(t);
  return i;
}

/**
 * Collega un <video> a un video servito da vod-stream: il file originale se il
 * browser lo legge (massima qualità, nessun carico sul server), altrimenti HLS
 * adattivo convertito al volo. La qualità si può poi forzare con setQuality.
 *
 * Qualità (stringhe):
 *   'auto'      il file se il browser lo legge, altrimenti HLS adattivo
 *   'original'  il file originale
 *   '720p', …   una sola variante HLS (quelle di info.renditions)
 *   'audio'     solo l'audio, in HLS (se il video ha l'audio)
 *
 * Lingue (se info.audioTracks non è vuoto): setAudioTrack(id) sceglie la
 * traccia; con una lingua diversa da quella del file si usa sempre HLS e
 * 'original' sparisce dalle qualità.
 *
 * @param {HTMLVideoElement} video
 * @param {object} o
 * @param {string} o.infoUrl         l'indirizzo di <id>/info.json
 * @param {string} [o.directUrl]     il file originale; senza, sempre HLS
 * @param {() => Promise<any>} [o.loadHls]  restituisce la classe Hls di hls.js
 * @param {boolean} [o.preferHls]    usa HLS anche se il file si potrebbe leggere
 * @param {string} [o.quality]       qualità di partenza (predefinita 'auto'); se
 *                                   non c'è per questo video si usa 'auto'
 * @param {number} [o.startTime]     secondi da cui partire
 * @param {string} [o.audioTrack]    lingua di partenza (id di info.audioTracks);
 *                                   se non c'è vale la predefinita
 * @param {object} [o.hlsConfig]     opzioni in più per hls.js
 * @param {(mode: 'direct'|'hls', url: string) => void} [o.onModeChange]
 * @param {(quality: string) => void} [o.onQualityChange]
 * @param {(id: string) => void} [o.onAudioTrackChange]
 * @param {(e: { mode: string, code: number|null }) => void} [o.onError]
 *        la riproduzione è fallita e non c'è un ripiego (file vuoto o
 *        rovinato, conversione impossibile)
 * @returns {Promise<{ mode: string, quality: string, qualities: string[], info: object|null,
 *   audioTracks: object[], audioTrack: string, setAudioTrack: (id: string) => Promise<void>,
 *   setQuality: (q: string) => Promise<void>, destroy: () => void }>}
 */
export async function attachVideo(video, o) {
  const state = {
    mode: null, quality: null, info: null, hls: null, destroyed: false,
    directBroken: false,
    audioTrack: ORIGINAL_TRACK,
    srcCleanup: [],  // listener della sorgente in uso, tolti a ogni cambio
    // Numero dell'ultimo caricamento: uno più vecchio, ancora in attesa di
    // hls.js, non deve montare la sua sorgente sopra quella nuova.
    loadGen: 0
  };
  const base = typeof location !== 'undefined' ? location.href : undefined;
  const infoUrl = new URL(o.infoUrl, base).href;

  try {
    const res = await fetch(infoUrl);
    if (res.ok) state.info = await res.json();
  } catch { /* server irraggiungibile: si prova il file */ }
  if (state.destroyed) return controller();

  const masterUrl = state.info ? new URL(state.info.masterPlaylist, infoUrl).href : null;
  const audioUrl = state.info?.audioPlaylist ? new URL(state.info.audioPlaylist, infoUrl).href : null;
  const renditionNames = (state.info?.renditions ?? []).map((r) => r.name);
  const nativeHls = video.canPlayType(HLS_MIME) !== '';
  const hlsPossible = nativeHls || !!o.loadHls;
  // Le lingue servono l'HLS: dove non c'è, resta solo l'audio del file.
  const audioTracks = hlsPossible ? (state.info?.audioTracks ?? []) : [];
  // Di solito 'orig'; un video senza audio con tracce extra parte dalla prima di queste.
  // o.audioTrack: la lingua da cui ripartire (es. dopo un ricollegamento), se c'è ancora.
  state.audioTrack = audioTracks.some((t) => t.id === o.audioTrack)
    ? o.audioTrack
    : audioTracks.find((t) => t.default)?.id ?? ORIGINAL_TRACK;

  // Il contesto delle decisioni pure (chooseSource, listQualities).
  const decisionContext = () => ({
    directUrl: o.directUrl, directBroken: state.directBroken,
    directPlayable: !masterUrl || canPlayDirect(video, state.info),
    preferHls: !!o.preferHls, hlsPossible, masterUrl, audioUrl,
    renditions: renditionNames, audioTracks, audioTrack: state.audioTrack
  });

  function on(type, fn, opts) {
    video.addEventListener(type, fn, opts);
    state.srcCleanup.push(() => video.removeEventListener(type, fn, opts));
  }

  function resetSource() {
    for (const fn of state.srcCleanup) fn();
    state.srcCleanup = [];
    state.hls?.destroy();
    state.hls = null;
  }

  // Nessun ripiego possibile: lo dice a chi usa il player.
  function fail() {
    if (state.destroyed) return;
    o.onError?.({ mode: state.mode, code: video.error?.code ?? null });
  }

  function seekOnceReady(t) {
    if (!(t > 0)) return;
    on('loadedmetadata', () => { video.currentTime = t; }, { once: true });
  }

  function setMode(mode, url, quality) {
    state.mode = mode;
    o.onModeChange?.(mode, url);
    if (state.quality !== quality) {
      state.quality = quality;
      o.onQualityChange?.(quality);
    }
  }

  function setAudioTrackState(id) {
    if (state.audioTrack === id) return;
    state.audioTrack = id;
    o.onAudioTrackChange?.(id);
  }

  // La lingua predefinita del gruppo (quella che il player usa da sé).
  const defaultTrack = () => audioTracks.find((t) => t.default)?.id ?? ORIGINAL_TRACK;

  // Porta la sorgente HLS in uso sulla lingua scelta. Vale per le playlist con
  // il gruppo delle lingue (master.m3u8, master-<q>.m3u8); a-<id> è già una
  // lingua sola. Senza tracce pronte non fa niente: ci riprova l'evento che
  // le annuncia (vedi useHls). Restituisce false se le tracce ci sono ma
  // quella scelta no: il player resta sulla sua, e chi chiama lo deve sapere.
  function selectAudioTrack() {
    // HLS nativo senza video.audioTracks (Chrome/Brave senza hls.js): la
    // lingua non si può cambiare, e dirlo è meglio che fingere di averlo fatto.
    if (!state.hls && !video.audioTracks) {
      console.warn('vod-stream: questo browser non sa cambiare lingua con l\'HLS nativo');
      return false;
    }
    // hls.js; altrimenti HLS nativo (Safari): video.audioTracks, una sola attiva.
    const list = state.hls ? (state.hls.audioTracks ?? []) : video.audioTracks;
    if (!list.length) return true;
    const tracks = state.hls ? list : Array.from(list, (t) => ({ name: t.label, lang: t.language }));
    const i = findTrackIndex(tracks, audioTracks, state.audioTrack);
    if (i < 0) {
      console.warn(`vod-stream: la lingua «${state.audioTrack}» non è tra le tracce del player`);
      return false;
    }
    if (state.hls) { if (state.hls.audioTrack !== i) state.hls.audioTrack = i; }
    else for (let k = 0; k < list.length; k++) list[k].enabled = k === i;
    return true;
  }

  // Dopo un caricamento la lingua si applica quando il player annuncia le
  // tracce; se la scelta non c'è, lo stato torna a quella che si sente.
  function selectAudioTrackLater() {
    if (!selectAudioTrack()) setAudioTrackState(defaultTrack());
  }

  function useDirect(startTime, quality) {
    video.src = o.directUrl;
    seekOnceReady(startTime);
    setMode('direct', o.directUrl, quality);
    // Ripiego: canPlayType a volte promette più di quanto il browser mantenga.
    // Se il file dà errore si passa a HLS dal punto in cui si era.
    if (!masterUrl) { on('error', fail, { once: true }); return; }
    let done = false;
    const fallback = () => {
      if (done || state.destroyed || state.mode !== 'direct') return;
      done = true;
      state.directBroken = true;
      const t = video.currentTime;
      const wasPlaying = !video.paused || video.autoplay;
      resetSource();
      load('auto', t).then((gen) => { if (wasPlaying && gen === state.loadGen) video.play().catch(() => {}); });
    };
    on('error', fallback, { once: true });
    // Peggio dell'errore: un codec video che il browser non sa decodificare
    // ma con l'audio sì (Chrome con certi HEVC/AV1). Nessun errore, parte
    // l'audio e l'immagine resta la copertina. Si riconosce dalla larghezza
    // 0 a metadati caricati.
    if (state.info?.videoCodec) {
      on('loadedmetadata', () => { if (video.videoWidth === 0) fallback(); }, { once: true });
    }
  }

  // HLS: il master (adattivo) o una sola playlist (una qualità, o l'audio).
  // hls.js accetta anche una playlist singola, quindi il percorso è lo stesso.
  async function useHls(startTime, url, quality, gen) {
    const grouped = audioTracks.length > 0 && quality !== 'audio';
    if (canUseNativeHls({ grouped, nativeHls, hasAudioTrackApi: !!video.audioTracks, hasLoadHls: !!o.loadHls })) {
      video.src = url;
      on('error', fail, { once: true });
      seekOnceReady(startTime);
      // Safari elenca le tracce del gruppo solo a metadati caricati.
      if (grouped) on('loadedmetadata', selectAudioTrackLater, { once: true });
      setMode('hls', url, quality);
      return;
    }
    const Hls = o.loadHls ? await o.loadHls() : null;
    if (state.destroyed || gen !== state.loadGen) return;
    if (Hls?.isSupported?.()) {
      const hls = new Hls({
        startPosition: startTime > 0 ? startTime : -1,
        // Si parte dalla prima qualità del master (la più veloce), poi decide l'ABR.
        startLevel: 0,
        capLevelToPlayerSize: true,
        maxBufferLength: 30,
        ...o.hlsConfig
      });
      hls.on(Hls.Events.ERROR, (_, data) => { if (data.fatal) fail(); });
      // hls.audioTracks si riempie qui, non a MANIFEST_PARSED: scegliendo
      // adesso hls.js non carica nemmeno la traccia predefinita.
      if (grouped) hls.on(Hls.Events.AUDIO_TRACKS_UPDATED, selectAudioTrackLater);
      hls.loadSource(url);
      hls.attachMedia(video);
      state.hls = hls;
      setMode('hls', url, quality);
      return;
    }
    // Né HLS nativo né hls.js: resta solo il file, con il suo audio.
    if (o.directUrl) {
      setAudioTrackState(ORIGINAL_TRACK);
      useDirect(startTime, 'original');
    }
  }

  // Restituisce il numero del caricamento: chi aspetta sa se nel frattempo
  // ne è partito un altro.
  async function load(quality, startTime) {
    const gen = ++state.loadGen;
    const src = chooseSource(quality, decisionContext());
    if (src?.mode === 'direct') useDirect(startTime, src.quality);
    else if (src) await useHls(startTime, src.url, src.quality, gen);
    return gen;
  }

  // Cambia sorgente restando allo stesso punto, alla stessa velocità, in
  // pausa o in riproduzione com'era.
  async function reload(quality) {
    const t = video.currentTime;
    const wasPlaying = !video.paused;
    const rate = video.playbackRate;
    resetSource();
    const gen = await load(quality, t);
    // Superato da un altro cambio: velocità e play/pausa li sistema quello.
    if (state.destroyed || gen !== state.loadGen) return;
    // Un nuovo src riporta la velocità a defaultPlaybackRate.
    video.defaultPlaybackRate = rate;
    video.playbackRate = rate;
    if (wasPlaying) video.play().catch(() => {});
  }

  await load(o.quality ?? 'auto', o.startTime);

  return controller();

  function controller() {
    return {
      get mode() { return state.mode; },
      get quality() { return state.quality; },
      get info() { return state.info; },
      /** Le qualità che si possono chiedere a setQuality, nell'ordine da mostrare. */
      get qualities() { return listQualities(decisionContext()); },
      /** Cambia qualità restando allo stesso punto, in pausa o in riproduzione com'era. */
      async setQuality(quality) {
        if (state.destroyed || quality === state.quality) return;
        await reload(quality);
      },
      /** Le lingue audio ({ id, lang, label, default }); vuoto se c'è solo quella del file. */
      get audioTracks() { return audioTracks; },
      /** L'id della lingua in uso. */
      get audioTrack() { return state.audioTrack; },
      /**
       * Cambia lingua dal punto in cui si è. Dentro l'HLS con il gruppo delle
       * lingue basta dirlo al player; dal file originale (che ha solo il suo
       * audio) o dalla playlist di una sola lingua ('audio') si ricarica.
       */
      async setAudioTrack(id) {
        if (state.destroyed || id === state.audioTrack || !audioTracks.some((t) => t.id === id)) return;
        if (state.mode === 'hls' && state.quality !== 'audio') {
          // Sul posto: si annuncia la lingua solo se il player ce l'ha davvero.
          const prev = state.audioTrack;
          state.audioTrack = id;
          if (!selectAudioTrack()) { state.audioTrack = prev; return; }
          state.audioTrack = prev;
          setAudioTrackState(id);
          return;
        }
        setAudioTrackState(id);
        // Dal file la qualità diventa 'auto': con un'altra lingua è il master.
        await reload(state.quality === 'original' ? 'auto' : state.quality);
      },
      destroy() {
        state.destroyed = true;
        resetSource();
        video.removeAttribute('src');
        video.load();
      }
    };
  }
}

/**
 * Avvisa quando il video sta caricando (per mostrare un'animazione di
 * buffering): all'avvio dopo play(), dopo un salto, quando la rete non tiene
 * il passo. In pausa non conta come buffering. Restituisce la funzione per
 * smettere di ascoltare.
 *
 * @param {HTMLVideoElement} video
 * @param {(buffering: boolean) => void} onChange
 */
export function watchBuffering(video, onChange) {
  let waiting = false;
  let seeking = false;
  let last = null;
  const emit = () => {
    const now = seeking || (waiting && !video.paused);
    if (now !== last) { last = now; onChange(now); }
  };
  const handlers = {
    waiting: () => { waiting = true; emit(); },
    seeking: () => { seeking = true; emit(); },
    seeked: () => { seeking = false; emit(); },
    playing: () => { waiting = false; emit(); },
    canplay: () => { waiting = false; emit(); },
    pause: emit,
    play: () => { if (video.readyState < 3) waiting = true; emit(); },
    emptied: () => { waiting = false; seeking = false; emit(); },
    ended: () => { waiting = false; emit(); },
    error: () => { waiting = false; seeking = false; emit(); }
  };
  for (const [t, fn] of Object.entries(handlers)) video.addEventListener(t, fn);
  emit();
  return () => { for (const [t, fn] of Object.entries(handlers)) video.removeEventListener(t, fn); };
}
