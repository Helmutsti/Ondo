import { useCallback, useEffect, useRef, useState } from 'react';
import { Trash2 } from 'lucide-react';
import { getVideoTracks, addVideoTracks, removeVideoTrack, getJob } from '../api/client.js';
import { showToast, updateToast } from '../lib/toast.js';
import { confirmDialog } from '../lib/dialog.js';

// Aspetta la fine del job (success/failed) con polling leggero. Si ferma se il
// pannello sparisce (isAlive() falso → null) e dopo troppi errori di fila
// (es. job inesistente) invece di insistere all'infinito.
const MAX_ERRORI = 10;
function waitJob(jobId, isAlive) {
  return new Promise((resolve) => {
    let errori = 0;
    const tick = async () => {
      if (!isAlive()) return resolve(null);
      try {
        const j = await getJob(jobId);
        errori = 0;
        if (j && (j.status === 'success' || j.status === 'failed')) return resolve(j);
      } catch (e) {
        if (++errori >= MAX_ERRORI) return resolve({ status: 'failed', error: { message: e.message } });
      }
      setTimeout(tick, 600);
    };
    tick();
  });
}

// Pannello «Tracce audio e sottotitoli»: cosa c'è accanto al video, cosa offre
// YouTube, scarico selezionato e rimozione. Chiede a YouTube (può metterci
// qualche secondo), quindi mostra subito uno stato di attesa.
export function TracksPanel({ videoId, downloaded, onChanged }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [sel, setSel] = useState({ audio: [], subtitles: [] });
  const [busy, setBusy] = useState(false);

  // La risposta di YouTube può arrivare tardi: va scartata se nel frattempo il
  // pannello è stato smontato o è passato a un altro video, altrimenti i codici
  // di una lingua di A finirebbero nel «Scarica» di B.
  const aliveRef = useRef(true);
  const idRef = useRef(videoId);
  idRef.current = videoId;
  const busyRef = useRef(false);
  useEffect(() => { aliveRef.current = true; return () => { aliveRef.current = false; }; }, []);
  const current = (id) => aliveRef.current && idRef.current === id;

  const load = useCallback(() => {
    const id = videoId;
    setError(null);
    setData(null);
    return getVideoTracks(id)
      .then((d) => { if (current(id)) setData(d); })
      .catch((e) => { if (current(id)) setError(e.message); });
  }, [videoId]);

  useEffect(() => {
    setSel({ audio: [], subtitles: [] });
    if (downloaded) load();
  }, [videoId, downloaded, load]);

  if (!downloaded) return null;
  if (error) return <div className="tracks-panel"><div className="tracks-note">{error}</div><div><button className="btn" onClick={load}>Riprova</button></div></div>;
  if (!data) return <div className="tracks-panel"><div className="tracks-note">Chiedo a YouTube quali lingue ci sono…</div></div>;

  const presentAudio = data.present?.audio ?? [];
  const presentSubs = data.present?.subtitles ?? [];
  const exAudio = new Set((data.excluded?.audio ?? []).map((x) => x.lang ?? x));
  const exSubs = new Set((data.excluded?.subtitles ?? []).map((x) => x.lang ?? x));
  // Si offre solo ciò che manca; l'audio originale c'è già nel file video.
  const availAudio = (data.available?.audio ?? []).filter((a) => !a.original && !presentAudio.some((p) => p.lang === a.lang));
  const availSubs = (data.available?.subtitles ?? []).filter((s) => !presentSubs.some((p) => p.lang === s.lang));
  const total = sel.audio.length + sel.subtitles.length;

  function toggle(kind, lang) {
    setSel((s) => ({ ...s, [kind]: s[kind].includes(lang) ? s[kind].filter((l) => l !== lang) : [...s[kind], lang] }));
  }

  async function refreshAll(id) {
    if (!current(id)) return;
    await load();
    if (current(id)) onChanged?.();
  }

  async function remove(kind, t) {
    const ok = await confirmDialog({
      title: kind === 'audio' ? 'Togliere questa traccia audio?' : 'Togliere questi sottotitoli?',
      message: `${t.label || t.lang} verrà eliminata dal disco. Non verrà riscaricata in automatico, ma potrai riaggiungerla da qui.`,
      confirmLabel: 'Togli',
      danger: true,
    });
    if (!ok) return;
    const id = videoId;
    try {
      await removeVideoTrack(videoId, kind, t.lang);
    } catch (e) {
      showToast(`Impossibile togliere la traccia (${e.message})`, 'error');
    }
    await refreshAll(id);
  }

  async function download() {
    if (busyRef.current) return;
    busyRef.current = true;
    const id = videoId;
    setBusy(true);
    const toastId = showToast('Scarico le tracce selezionate…', 'info', 0);
    try {
      const { jobId } = await addVideoTracks(videoId, sel);
      const job = await waitJob(jobId, () => current(id));
      if (!job) {
        // Pannello chiuso: il job prosegue, il toast non deve restare appeso.
        updateToast(toastId, { message: 'Download tracce in corso: lo trovi in Cronologia.', type: 'info' });
        return;
      }
      if (job.status === 'failed') updateToast(toastId, { message: `Download tracce fallito (${job.error?.message ?? 'errore sconosciuto'})`, type: 'error' });
      else updateToast(toastId, { message: 'Tracce scaricate.', type: 'success' });
      if (current(id)) setSel({ audio: [], subtitles: [] });
    } catch (e) {
      updateToast(toastId, { message: `Download tracce fallito (${e.message})`, type: 'error' });
    } finally {
      busyRef.current = false;
      if (current(id)) setBusy(false);
    }
    await refreshAll(id);
  }

  // L'etichetta delle tracce presenti dice già «(automatici)» (la scrive il
  // core); quelle disponibili su YouTube no, e lì la nota resta.
  const renderPresent = (kind, list) => list.map((t) => (
    <li key={`${kind}-${t.lang}`} className="tracks-row">
      <span>{t.label || t.lang}</span>
      <button className="icon-btn small-icon" title="Togli" aria-label={`Togli ${t.label || t.lang}`} onClick={() => remove(kind, t)}><Trash2 size={14} /></button>
    </li>
  ));

  const renderAvail = (kind, list, excluded) => list.map((t) => (
    <li key={`${kind}-${t.lang}`}>
      <label className="tracks-row tracks-check">
        <input type="checkbox" checked={sel[kind].includes(t.lang)} disabled={busy} onChange={() => toggle(kind, t.lang)} />
        <span>{t.label || t.lang}{t.auto && <span className="hint"> · automatici</span>}{excluded.has(t.lang) && <span className="hint"> · tolta in precedenza</span>}</span>
      </label>
    </li>
  ));

  const nothing = availAudio.length === 0 && availSubs.length === 0;

  return (
    <div className="tracks-panel">
      {data.live === false && <div className="tracks-note">YouTube non risponde: elenco dai dati salvati, potrebbe non essere aggiornato.</div>}

      <div className="tracks-section">
        <div className="tracks-title">Presenti</div>
        {presentAudio.length + presentSubs.length === 0
          ? <div className="hint">Nessuna traccia aggiuntiva scaricata.</div>
          : (
            <ul className="tracks-list">
              {presentAudio.length > 0 && <li className="tracks-kind">Audio</li>}
              {renderPresent('audio', presentAudio)}
              {presentSubs.length > 0 && <li className="tracks-kind">Sottotitoli</li>}
              {renderPresent('subtitles', presentSubs)}
            </ul>
          )}
      </div>

      <div className="tracks-section">
        <div className="tracks-title">Disponibili su YouTube</div>
        {nothing ? <div className="hint">Nessuna traccia aggiuntiva disponibile per questo video.</div> : (
          <>
            <ul className="tracks-list">
              {availAudio.length > 0 && <li className="tracks-kind">Audio</li>}
              {renderAvail('audio', availAudio, exAudio)}
              {availSubs.length > 0 && <li className="tracks-kind">Sottotitoli</li>}
              {renderAvail('subtitles', availSubs, exSubs)}
            </ul>
            <button className="btn btn-primary" disabled={busy || total === 0} onClick={download}>Scarica selezionate</button>
          </>
        )}
      </div>
    </div>
  );
}
