import { useCallback, useEffect, useState } from 'react';
import { Trash2 } from 'lucide-react';
import { getVideoTracks, addVideoTracks, removeVideoTrack, getJob } from '../api/client.js';
import { showToast, updateToast } from '../lib/toast.js';
import { confirmDialog } from '../lib/dialog.js';

// Aspetta la fine del job (success/failed) con polling leggero.
function waitJob(jobId) {
  return new Promise((resolve) => {
    const tick = async () => {
      try {
        const j = await getJob(jobId);
        if (j && (j.status === 'success' || j.status === 'failed')) return resolve(j);
      } catch { /* riprova */ }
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

  const load = useCallback(() => {
    setError(null);
    return getVideoTracks(videoId).then(setData).catch((e) => setError(e.message));
  }, [videoId]);

  useEffect(() => {
    setData(null);
    setSel({ audio: [], subtitles: [] });
    if (downloaded) load();
  }, [videoId, downloaded, load]);

  if (!downloaded) return null;
  if (error) return <div className="tracks-panel"><div className="tracks-note">{error}</div></div>;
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

  async function refreshAll() {
    await load();
    onChanged?.();
  }

  async function remove(kind, t) {
    const ok = await confirmDialog({
      title: kind === 'audio' ? 'Togliere questa traccia audio?' : 'Togliere questi sottotitoli?',
      message: `${t.label || t.lang} verrà eliminata dal disco. Non verrà riscaricata in automatico, ma potrai riaggiungerla da qui.`,
      confirmLabel: 'Togli',
      danger: true,
    });
    if (!ok) return;
    try {
      await removeVideoTrack(videoId, kind, t.lang);
    } catch (e) {
      showToast(`Impossibile togliere la traccia (${e.message})`, 'error');
    }
    await refreshAll();
  }

  async function download() {
    setBusy(true);
    const toastId = showToast('Scarico le tracce selezionate…', 'info', 0);
    try {
      const { jobId } = await addVideoTracks(videoId, sel);
      const job = await waitJob(jobId);
      if (job.status === 'failed') updateToast(toastId, { message: `Download tracce fallito (${job.error?.message ?? 'errore sconosciuto'})`, type: 'error' });
      else updateToast(toastId, { message: 'Tracce scaricate.', type: 'success' });
      setSel({ audio: [], subtitles: [] });
    } catch (e) {
      updateToast(toastId, { message: `Download tracce fallito (${e.message})`, type: 'error' });
    }
    await refreshAll();
    setBusy(false);
  }

  const renderPresent = (kind, list) => list.map((t) => (
    <li key={`${kind}-${t.lang}`} className="tracks-row">
      <span>{t.label || t.lang}{t.auto && <span className="hint"> · automatici</span>}</span>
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
