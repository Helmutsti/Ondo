import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useLocation, useNavigate } from 'react-router-dom';
import { X, Maximize2, Play, Eye, EyeOff, Headphones, FileWarning } from 'lucide-react';
import {
  usePlayer, useMiniPlayerEnabled,
  setPlaying, setStarted, setVideoEl, setDetached, setMinimized, clear, consumePendingPlay, getPendingPlay, getPlayerState
} from '../lib/playerStore.js';
import { useQueueAdvance } from '../hooks/useQueueAdvance.js';
import { useMediaSession } from '../hooks/useMediaSession.js';
import { PlayerControls, PlayerSettings, PlayerSubtitles } from './PlayerControls.jsx';
import { attachVideo, watchBuffering } from 'vod-stream/client';
import { apiUrl } from '../lib/apiBase.js';
import { useDiscreet, revealPlayer, concealPlayer } from '../lib/discreetStore.js';
import { loadSubtitlePref, saveSubtitlePref, pickSubtitleLang } from '../lib/subtitles.js';

// Mini-player desktop-only (scelta di scope M54): su schermo piccolo vale il
// comportamento attuale (il video si ferma al cambio pagina), così non resta
// audio in sottofondo da un riquadro nascosto. La soglia coincide col
// breakpoint mobile del CSS.
// Qualità scelta dall'ingranaggio: vale anche per i video successivi, come su
// YouTube. Solo localStorage, come le altre preferenze del player.
const QUALITY_KEY = 'ondo:playbackQuality';
function loadQuality() {
  try { return localStorage.getItem(QUALITY_KEY) || 'auto'; } catch { return 'auto'; }
}
function saveQuality(q) {
  try { localStorage.setItem(QUALITY_KEY, q); } catch { /* modalità privata */ }
}

const NO_SUBTITLES = [];

function isDesktopViewport() {
  return typeof window !== 'undefined' && window.matchMedia('(min-width: 641px)').matches;
}

// Mini-player persistente (M54). Un UNICO <video> per tutta la GUI, montato
// qui (in Layout, sopra il router) così sopravvive al cambio di route — la
// causa stessa del vecchio bug PiP era che il <video> viveva dentro
// VideoDetailPage e React lo smontava cambiando pagina.
//
// Reparenting senza reload: il <video> non viene mai ricreato. Vive dentro un
// nodo DOM stabile (`mountRef`), creato una sola volta, in cui React "porta"
// (createPortal) il contenuto del player. Quel nodo viene poi SPOSTATO a mano
// (appendChild) tra lo slot della pagina di dettaglio (#player-dock-slot) e il
// riquadro flottante in basso a destra. Spostare un nodo <video> con
// appendChild non ne resetta la riproduzione; ricrearlo (che accadrebbe se il
// <video> fosse figlio diretto di un portale il cui target cambia) sì — per
// questo il portale punta sempre allo STESSO nodo e muoviamo il nodo, non il
// portale.
export function MiniPlayer() {
  const { current, playing, started, detached, minimized } = usePlayer();
  const discreet = useDiscreet();
  const enabled = useMiniPlayerEnabled();
  const location = useLocation();
  const navigate = useNavigate();
  const goToNext = useQueueAdvance();
  useMediaSession(current, goToNext);
  const [buffering, setBuffering] = useState(false);
  const videoRef = useRef(null);
  // Lo stesso elemento anche come stato, per i comandi che lo ascoltano.
  const [videoNode, setVideoNode] = useState(null);
  const bindVideo = useCallback((el) => { videoRef.current = el; setVideoEl(el); setVideoNode(el); }, []);
  const streamRef = useRef(null);
  const [stream, setStream] = useState({ quality: null, qualities: [], info: null, audioTracks: [], audioTrack: null });
  const sync = useCallback((p) => setStream({
    quality: p.quality, qualities: p.qualities, info: p.info, audioTracks: p.audioTracks, audioTrack: p.audioTrack
  }), []);
  // Lingua audio in arrivo: dal file originale si ricarica la sorgente (HLS),
  // ci vuole un attimo e va detto.
  const [audioPending, setAudioPending] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [subtitlesOpen, setSubtitlesOpen] = useState(false);
  // Lingua dei sottotitoli mostrata (null = spenti).
  const [subtitleLang, setSubtitleLang] = useState(null);
  // Il file non si riesce a riprodurre in nessun modo (vuoto, rovinato).
  const [failed, setFailed] = useState(false);
  const floatHomeRef = useRef(null);

  // Nodo di montaggio stabile: creato una volta sola, mai ricreato.
  const mountRef = useRef(null);
  if (mountRef.current === null && typeof document !== 'undefined') {
    const el = document.createElement('div');
    el.className = 'global-player';
    mountRef.current = el;
  }

  const onOwnPage = !!current && location.pathname === `/videos/${current.id}`;
  // Agganciato alla pagina solo se NON minimizzato manualmente: "minimizza"
  // forza il flottante anche restando sulla pagina del video.
  const docked = onOwnPage && !minimized;
  // Flotta se: mini-player attivo, desktop, non agganciato, e o è in
  // riproduzione, o è stato staccato/minimizzato.
  //   - `playing`: rende `floating` vero NELLO STESSO render della navigazione
  //     (stato sincrono dallo store), così il <video> non si smonta mai per un
  //     commit — se dipendesse solo da `detached` (impostato in un effetto dopo
  //     il commit) ci sarebbe un frame senza player e il media ripartirebbe da
  //     capo, tagliando la riproduzione. È il nodo di continuità della M54.
  //   - `detached`: mantiene il riquadro anche mettendo in pausa (altrimenti
  //     sparirebbe al primo `onPause`).
  //   - `minimized`: "minimizza" manuale, forza il flottante sulla stessa pagina.
  const desktop = isDesktopViewport();
  const floating = !!current && !docked && enabled && desktop && (playing || detached || minimized);
  const shouldShow = docked || floating;

  // Riposiziona il nodo del player: nello slot della pagina (dock) o nel
  // riquadro flottante. useLayoutEffect per farlo prima del paint (niente
  // sfarfallio). appendChild è idempotente grazie al controllo su parentNode.
  useLayoutEffect(() => {
    const mount = mountRef.current;
    if (!mount || !shouldShow) return;
    if (docked) {
      const slot = document.getElementById('player-dock-slot');
      if (slot && mount.parentNode !== slot) slot.appendChild(mount);
      mount.classList.toggle('global-player--docked', true);
      mount.classList.toggle('global-player--floating', false);
    } else if (floating) {
      const home = floatHomeRef.current;
      if (home && mount.parentNode !== home) home.appendChild(mount);
      mount.classList.toggle('global-player--docked', false);
      mount.classList.toggle('global-player--floating', true);
    }
  });

  // Transizione al cambio pagina. Legge lo stato fresco dallo store (non le
  // closure di render, che potrebbero essere sfasate durante la navigazione):
  // - tornati sulla pagina del video → ri-agganciato, azzera "staccato";
  // - lasciata la pagina mentre in riproduzione e mini-player attivo → stacca
  //   nel riquadro flottante;
  // - altrimenti (in pausa, mini-player OFF) e non già staccato → ferma e chiude
  //   (ripristina il comportamento pre-M54: l'audio non resta in sottofondo).
  useEffect(() => {
    const st = getPlayerState();
    if (!st.current) return;
    const own = location.pathname === `/videos/${st.current.id}`;
    if (own) {
      // Tornati sulla pagina del video: ri-agganciato, azzera staccato/minimizzato.
      setDetached(false);
      setMinimized(false);
      return;
    }
    if (st.enabled && st.playing && isDesktopViewport()) {
      setDetached(true);
    } else if (!st.detached && !st.minimized) {
      videoRef.current?.pause();
      clear();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.pathname]);

  // Disattivazione del mini-player (requisito e): si torna al comportamento
  // normale. Azzera "minimizza" (così sulla pagina del video il player si
  // ri-aggancia e continua); se si è fuori dalla pagina del video, ferma e chiude.
  useEffect(() => {
    if (enabled) return;
    setMinimized(false);
    if (current && !onOwnPage) {
      videoRef.current?.pause();
      clear();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled]);

  // Autoplay richiesto (setCurrent con play:true): parte quando l'elemento con
  // il nuovo src è montato. L'effetto scatta al cambio di id, cioè dopo che il
  // portale ha (ri)montato il <video> e videoRef è aggiornato.
  // Autoplay robusto al remount (M60-fix): l'intento (pendingPlay nello store)
  // resta finché la riproduzione non parte davvero (onPlay lo consuma). Il play
  // va TENTATO quando l'elemento è pronto — non al solo cambio di id, perché
  // durante l'avanzamento di coda l'elemento <video> viene rimontato DOPO il
  // cambio di id (a quel punto videoRef.current è ancora null e il play andava
  // perso). Perciò si (ri)tenta qui (cambio id, se l'elemento c'è già) e sugli
  // eventi loadedmetadata/canplay dell'elemento (vedi il <video> sotto).
  // Sorgente del <video> (packages/vod-stream): il file originale se questo
  // browser lo sa leggere, altrimenti l'HLS adattivo convertito al volo dal
  // server — che parte in 360p e sale da solo, e permette di saltare ovunque.
  // hls.js si scarica solo dove HLS non è nativo e il file non va (Safari e
  // iPhone hanno HLS nativo). Si ricollega a ogni cambio di video.
  const videoId = current?.id ?? null;
  const directUrl = current?.videoUrl ?? null;
  // Lingue audio aggiunte o tolte a video aperto: il gruppo audio dell'HLS si
  // legge solo all'aggancio, quindi ci si ricollega. Lo stato di prima (punto,
  // play/pausa) si annota allo smontaggio, perché destroy() svuota il <video>.
  const audioKey = current?.audioKey ?? '';
  const resumeRef = useRef(null);
  useEffect(() => {
    const el = videoRef.current;
    if (!el || !videoId || !directUrl) return undefined;
    let player = null;
    let cancelled = false;
    const before = resumeRef.current;
    resumeRef.current = null;
    const resume = before && before.videoId === videoId && before.audioKey !== audioKey ? before : null;
    // Animazione di caricamento: all'avvio, dopo un salto, quando la rete o la
    // conversione non tengono il passo. Mai in pausa.
    const stopWatching = watchBuffering(el, setBuffering);
    setFailed(false);
    attachVideo(el, {
      infoUrl: apiUrl(`/media/stream/${encodeURIComponent(videoId)}/info.json`),
      directUrl,
      quality: loadQuality(),
      // si riparte anche dalla lingua scelta, se c'è ancora (altrimenti la predefinita)
      ...(resume && { startTime: resume.time, audioTrack: resume.audioTrack }),
      loadHls: () => import('hls.js').then((m) => m.default),
      // Anche i ripieghi automatici (file illeggibile → HLS) cambiano la qualità.
      onQualityChange: () => { if (player) sync(player); },
      // Con un'altra lingua cambiano anche le qualità offerte («Originale» no).
      onAudioTrackChange: () => { if (player) sync(player); },
      onError: () => { setFailed(true); setSettingsOpen(false); setSubtitlesOpen(false); }
    }).then((p) => {
      if (cancelled) { p.destroy(); return; }
      player = p;
      streamRef.current = p;
      sync(p);
      attemptAutoplay();
      if (resume?.playing) el.play().catch(() => {});
    });
    return () => {
      cancelled = true;
      resumeRef.current = { videoId, audioKey, time: el.currentTime, playing: !el.paused, audioTrack: player?.audioTrack };
      stopWatching();
      setBuffering(false);
      setSettingsOpen(false);
      setSubtitlesOpen(false);
      setAudioPending(false);
      if (streamRef.current === player) streamRef.current = null;
      player?.destroy();
    };
  }, [videoId, directUrl, shouldShow, audioKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const attemptAutoplay = () => {
    if (current && getPendingPlay() === current.id) {
      videoRef.current?.play().catch(() => {});
    }
  };
  useEffect(() => { attemptAutoplay(); }, [current?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // Fine video: prosegue la coda M52 tramite il percorso condiviso con i pulsanti
  // "Successivo" manuali (M57) — vedi hooks/useQueueAdvance.js. Se agganciati
  // alla pagina di dettaglio si naviga al successivo; se si sta guardando dal
  // riquadro flottante si carica e riproduce il successivo senza cambiare pagina.
  function handleEnded() {
    goToNext();
  }

  function chooseQuality(q) {
    saveQuality(q);
    streamRef.current?.setQuality(q);
  }

  // Cambio di lingua audio: «Preparo l'audio…» finché il player non ha finito.
  // Non si spegne su onAudioTrackChange: dal file originale scatta PRIMA di
  // ricaricare, cioè proprio all'inizio dell'attesa. Se la lingua non c'è il
  // player resta sulla sua (e lo stato sotto lo rispecchia).
  function chooseAudioTrack(id) {
    const p = streamRef.current;
    if (!p || id === p.audioTrack) return;
    setAudioPending(true);
    p.setAudioTrack(id).catch(() => {}).finally(() => {
      if (streamRef.current !== p) return;
      setAudioPending(false);
      sync(p);
    });
  }

  // Sottotitoli: file .vtt a parte, aggiunti come <track> del <video> (sotto).
  // All'apertura di un video vale la lingua preferita, se c'è; se cambiano
  // le tracce dello stesso video (scheda «Tracce») si tiene la scelta finché
  // quella lingua esiste ancora.
  const subtitles = current?.subtitles ?? NO_SUBTITLES;
  const subtitlesKey = subtitles.map((s) => `${s.lang} ${s.url}`).join('|');
  const subtitlesVideoRef = useRef(null);
  useEffect(() => {
    if (subtitlesVideoRef.current !== videoId) {
      subtitlesVideoRef.current = videoId;
      setSubtitleLang(pickSubtitleLang(subtitles, loadSubtitlePref()));
      return;
    }
    setSubtitleLang((lang) => pickSubtitleLang(subtitles, lang));
  }, [videoId, subtitlesKey]); // eslint-disable-line react-hooks/exhaustive-deps

  function chooseSubtitles(lang) {
    setSubtitleLang(lang);
    saveSubtitlePref(lang);
  }
  // Tasto C: spenti ↔ la lingua preferita (o la prima che c'è).
  function toggleSubtitles() {
    if (subtitleLang) { chooseSubtitles(null); return; }
    if (subtitles.length) chooseSubtitles(pickSubtitleLang(subtitles, loadSubtitlePref()) ?? subtitles[0].lang);
  }

  // Mostra la traccia scelta, spegne le altre. Si riapplica: al cambio di
  // sorgente (file ↔ HLS) i <track> restano ma alcuni browser ne azzerano lo
  // stato; e hls.js, quando sceglie i suoi sottotitoli (qui nessuno), spegne
  // ogni traccia di testo che trova. Se invece la cambia l'utente dal menu di
  // sistema (iPhone, schermo intero nativo) si segue la sua scelta.
  useEffect(() => {
    const el = videoNode;
    if (!el) return undefined;
    const ours = () => Array.from(el.querySelectorAll('track'), (t) => ({ lang: t.getAttribute('srclang'), track: t.track }));
    const apply = () => {
      for (const { lang, track } of ours()) {
        const mode = lang === subtitleLang ? 'showing' : 'disabled';
        if (track.mode !== mode) track.mode = mode;
      }
    };
    const onChange = () => {
      const list = ours();
      const showing = list.find((t) => t.track.mode === 'showing');
      if (showing && showing.lang !== subtitleLang) { chooseSubtitles(showing.lang); return; }
      if (!showing && subtitleLang && el.webkitDisplayingFullscreen) { chooseSubtitles(null); return; }
      apply();
    };
    apply();
    el.addEventListener('loadedmetadata', apply);
    el.textTracks.addEventListener('addtrack', apply);
    el.textTracks.addEventListener('change', onChange);
    return () => {
      el.removeEventListener('loadedmetadata', apply);
      el.textTracks.removeEventListener('addtrack', apply);
      el.textTracks.removeEventListener('change', onChange);
    };
  }, [videoNode, subtitleLang, subtitlesKey]); // eslint-disable-line react-hooks/exhaustive-deps

  // X del riquadro flottante: ferma la riproduzione e chiude. Se però si è
  // sulla pagina del video (riquadro aperto con «minimizza») il player non va
  // buttato: la pagina non lo ri-registrerebbe e resterebbe uno slot vuoto.
  // Lì la X lo mette in pausa e lo riporta nella pagina, dov'era.
  function handleClose() {
    videoRef.current?.pause();
    if (onOwnPage) {
      setMinimized(false);
      setDetached(false);
      return;
    }
    clear();
  }

  // Ripristina il video a schermo intero dal riquadro flottante: annulla
  // staccato/minimizzato e, se non si è già sulla sua pagina, ci naviga.
  function handleExpand() {
    setMinimized(false);
    setDetached(false);
    if (current && location.pathname !== `/videos/${current.id}`) {
      navigate(`/videos/${current.id}`);
    }
  }

  // Copertina "clicca per riprodurre": mai sopra un video che sta andando (se
  // il play parte da fuori — tasti del sistema, cuffie, ripiego su HLS — e
  // `started` resta indietro, coprirebbe l'immagine con l'audio che scorre).
  const coverShown = docked && !started && !playing && !failed;
  // «Mostra» con la censura immagini: vale anche per le copertine che il
  // player disegna al posto del video (solo audio, «riproduci»), non solo per
  // il velo sopra il video.
  const revealed = !!current && discreet.revealedId === current.id;

  const portalContent = current && (
    <>
      <video
        ref={bindVideo}
        className="gp-video"
        playsInline
        preload="metadata"
        poster={current.thumbnailUrl || undefined}
        onLoadedMetadata={attemptAutoplay}
        onCanPlay={attemptAutoplay}
        onPlay={() => { consumePendingPlay(current.id); setStarted(true); setPlaying(true); }}
        onPause={() => setPlaying(false)}
        onEnded={handleEnded}
      >
        {/* Stessa origine della pagina (o del server media, con crossOrigin
            se mai fosse altrove: i .vtt di un'altra origine il browser non li
            carica senza CORS). La scelta la fa l'effetto sopra, non `default`. */}
        {subtitles.map((s) => (
          <track key={s.url} kind="subtitles" src={s.url} srcLang={s.lang} label={s.label} />
        ))}
      </video>
      {/* Modalità discreta: velo sfocato sopra l'immagine. Non intercetta i
          clic (i controlli nativi sotto restano usabili); "Mostra" lo toglie
          per il solo video corrente. */}
      {/* Solo audio: la copertina al posto dell'immagine, che non c'è. */}
      {stream.quality === 'audio' && (
        <div className={`player-audio${revealed ? ' revealed' : ''}`}>
          {current.thumbnailUrl && <img className="player-audio-bg" src={current.thumbnailUrl} alt="" />}
          {current.thumbnailUrl && <img className="player-audio-art" src={current.thumbnailUrl} alt="" />}
          <span className="player-audio-label"><Headphones size={13} />Solo audio</span>
        </div>
      )}
      {discreet.mode !== 'off' && discreet.revealedId !== current.id && (
        <>
          {/* Non sopra la copertina "riproduci": la sfocherebbe insieme al
              tasto play. Lì l'immagine è già sfocata dalla regola sulle <img>,
              e sotto non c'è ancora nessun fotogramma da nascondere. */}
          {!coverShown && <div className="discreet-veil" />}
          {/* Fuori dal velo: sopra i comandi del player, che coprono il velo. */}
          <button className="discreet-reveal" onClick={() => revealPlayer(current.id)} title="Mostra l'immagine di questo video">
            <Eye size={13} />Mostra
          </button>
        </>
      )}
      {/* Già scoperto: «Nascondi» rimette subito il velo. Compare con i comandi
          del player, per non restare sopra il video mentre lo si guarda. */}
      {discreet.mode !== 'off' && revealed && (
        <button className="discreet-reveal discreet-conceal" onClick={concealPlayer} title="Nascondi di nuovo l'immagine di questo video">
          <EyeOff size={13} />Nascondi
        </button>
      )}
      {audioPending && (
        <div className="player-note" role="status">Preparo l'audio…</div>
      )}
      {buffering && (docked ? started : true) && (
        <div className="player-buffering" aria-label="Caricamento" role="status">
          <span className="player-buffering-ring" />
        </div>
      )}
      {coverShown && (
        <button className={`player-cover${revealed ? ' revealed' : ''}`} onClick={() => videoRef.current?.play()} aria-label="Riproduci">
          {current.thumbnailUrl && <img src={current.thumbnailUrl} alt="" />}
          <span className="player-cover-play"><Play size={28} fill="currentColor" /></span>
        </button>
      )}
      {failed && (
        <div className="player-error" role="alert">
          <FileWarning size={30} />
          <strong>Questo video non si riesce a riprodurre</strong>
          <span>Il file è vuoto o rovinato. Puoi riscaricarlo dal menu ⋮ qui sotto.</span>
        </div>
      )}
      {!failed && (floating || started || playing) && (
        <PlayerControls
          video={videoNode}
          container={mountRef.current}
          compact={floating}
          quality={stream.quality}
          settingsOpen={settingsOpen && !floating}
          setSettingsOpen={(v) => { setSettingsOpen(v); if (v) setSubtitlesOpen(false); }}
          hasSubtitles={subtitles.length > 0}
          subtitlesOn={!!subtitleLang}
          subtitlesOpen={subtitlesOpen && !floating}
          setSubtitlesOpen={(v) => { setSubtitlesOpen(v); if (v) setSettingsOpen(false); }}
          onToggleSubtitles={toggleSubtitles}
        />
      )}
      {settingsOpen && !floating && !failed && (
        <PlayerSettings
          video={videoNode}
          quality={stream.quality}
          qualities={stream.qualities}
          info={stream.info}
          onQuality={chooseQuality}
          audioTracks={stream.audioTracks}
          audioTrack={stream.audioTrack}
          audioPending={audioPending}
          onAudioTrack={chooseAudioTrack}
          onClose={() => setSettingsOpen(false)}
        />
      )}
      {subtitlesOpen && !floating && !failed && subtitles.length > 0 && (
        <PlayerSubtitles
          subtitles={subtitles}
          lang={subtitleLang}
          onChoose={chooseSubtitles}
          onClose={() => setSubtitlesOpen(false)}
        />
      )}
      {floating && (
        <div className="gp-chrome">
          <button
            className="gp-bar"
            onClick={handleExpand}
            title="Torna al video"
          >
            <Maximize2 size={13} />
            <span className="gp-title discreet-text">{current.title}</span>
          </button>
          <button className="gp-close" onClick={handleClose} title="Chiudi" aria-label="Chiudi mini-player">
            <X size={15} />
          </button>
        </div>
      )}
    </>
  );

  return (
    <>
      {/* Casa del riquadro flottante: contenitore fisso in basso a destra, in cui
          viene spostato il nodo del player quando non si è sulla pagina del video. */}
      <div ref={floatHomeRef} className={`mini-float-home${floating ? ' visible' : ''}`} />
      {shouldShow && mountRef.current && createPortal(portalContent, mountRef.current)}
    </>
  );
}
