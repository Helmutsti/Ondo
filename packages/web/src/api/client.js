// Client sottile su packages/server: una funzione per endpoint, stessa forma
// dei nomi in @catalog/core così la corrispondenza resta ovvia. Nessuna
// logica applicativa qui — solo fetch + propagazione dell'errore.
import { apiUrl, resolveMediaUrls } from '../lib/apiBase.js';

async function request(path, options) {
  const res = await fetch(apiUrl(path), {
    headers: { 'Content-Type': 'application/json' },
    ...options
  });
  const isJson = res.headers.get('content-type')?.includes('application/json');
  const body = isJson ? await res.json() : null;
  if (!res.ok) {
    throw new Error(body?.error ?? `Richiesta fallita (${res.status})`);
  }
  // Riscrive i path /media/... assoluti verso API_BASE_URL quando impostato
  // (default: nessun cambiamento, vedi lib/apiBase.js).
  return resolveMediaUrls(body);
}

function qs(params = {}) {
  const entries = Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== '');
  if (entries.length === 0) return '';
  return `?${new URLSearchParams(entries).toString()}`;
}

export const listVideos = () => request('/api/videos');
// «Ignora per sempre»: cancellato dalla libreria con i suoi file, e la sync non lo reinserisce.
export const ignoreVideo = (id) =>
  request(`/api/videos/${encodeURIComponent(id)}/ignore`, { method: 'POST' });
export const listIgnored = () => request('/api/ignored');
export const unignoreVideo = (id) => request(`/api/ignored/${encodeURIComponent(id)}`, { method: 'DELETE' });
export const setMetadataParallel = (metadataParallel) =>
  request('/api/config/metadata-parallel', { method: 'POST', body: JSON.stringify({ metadataParallel }) });
export const getVideo = (id) => request(`/api/videos/${encodeURIComponent(id)}`);
// Nasconde/mostra un video (asse `hidden` del modello a flag, M25).
export const setHidden = (id, hidden) =>
  request(`/api/videos/${encodeURIComponent(id)}/hidden`, { method: 'POST', body: JSON.stringify({ hidden }) });
// Preferito (asse `favorite` del modello a flag, M43).
export const setFavorite = (id, favorite) =>
  request(`/api/videos/${encodeURIComponent(id)}/favorite`, { method: 'POST', body: JSON.stringify({ favorite }) });
// Aggiorna metadati + copertina (M31); sui rimossi funge da ri-verifica.
export const refreshMetadata = (id) =>
  request(`/api/videos/${encodeURIComponent(id)}/metadata/refresh`, { method: 'POST' });
// download:false → aggiunge solo il video alla libreria senza scaricarlo
// (checkbox "Download immediato" non spuntato, M29). Default: scarica subito.
export const downloadSingle = (url, download = true) =>
  request('/api/videos/download-single', { method: 'POST', body: JSON.stringify({ url, download }) });
// M55: analizza un download prima di avviarlo (per il confirm "elimina e
// ri-scarica" e la scelta audio A/B). Passa { videoId } per un video già in
// catalogo, oppure { url } per un link nuovo (crea lo stub, NON avvia il job).
// Ritorna { videoId, title, alreadyDownloaded, needsAudioChoice, maxVideoHeight, maxCombinedHeight, ... }.
export const analyzeDownload = ({ url, videoId }) =>
  request('/api/videos/analyze-download', {
    method: 'POST',
    body: JSON.stringify(videoId ? { videoId } : { url })
  });
// M55: avvia il download di un video in catalogo con la strategia audio scelta
// ('combined' | 'merged' | undefined) e, opzionalmente, eliminando prima la
// copia esistente (deleteFirst). Sostituisce triggerJob('downloadSingle') diretto
// quando serve passare per il confirm/scelta.
// maxHeight (M56): tetto di risoluzione scelto dall'utente — un numero (px di
// altezza), oppure null per "massima disponibile". Omesso = default di config.
export const downloadVideoById = (id, { audioStrategy, deleteFirst, maxHeight } = {}) =>
  request(`/api/videos/${encodeURIComponent(id)}/download`, {
    method: 'POST',
    body: JSON.stringify({ audioStrategy, deleteFirst, maxHeight })
  });

// Tracce extra di un video: { present, excluded, available, live }.
export const getVideoTracks = (id) => request(`/api/videos/${encodeURIComponent(id)}/tracks`);
// Avvia il job che scarica le lingue scelte ({ audio: ['en'], subtitles: ['it'] }) → { jobId }.
export const addVideoTracks = (id, { audio = [], subtitles = [] }) =>
  request(`/api/videos/${encodeURIComponent(id)}/tracks`, { method: 'POST', body: JSON.stringify({ audio, subtitles }) });
// Toglie una traccia ('audio' | 'subtitles') e ricorda di non rimetterla → video aggiornato.
export const removeVideoTrack = (id, kind, lang) =>
  request(`/api/videos/${encodeURIComponent(id)}/tracks/${encodeURIComponent(kind)}/${encodeURIComponent(lang)}`, { method: 'DELETE' });

export const searchVideos = (q, limit) => request(`/api/search${qs({ q, limit })}`);

// Profili creator: uno o più canali della stessa persona.
const profilePath = (id, rest = '') => `/api/profiles/${encodeURIComponent(id)}${rest}`;
export const listProfiles = () => request('/api/profiles');
export const getProfile = (id) => request(profilePath(id));
export const listProfileVideos = (id) => request(profilePath(id, '/videos'));
export const updateProfile = (id, changes) =>
  request(profilePath(id), { method: 'PATCH', body: JSON.stringify(changes) });
export const mergeChannels = (id, channelKeys) =>
  request(profilePath(id, '/channels'), { method: 'POST', body: JSON.stringify({ channelKeys }) });
// Risponde con il profilo NUOVO, quello che ora contiene il canale.
export const splitChannel = (id, channelKey) =>
  request(profilePath(id, `/channels/${encodeURIComponent(channelKey)}/split`), { method: 'POST' });
export const setChannelPhoto = (id, channelKey) =>
  request(profilePath(id, '/avatar'), { method: 'POST', body: JSON.stringify({ channelKey }) });
export const uploadProfilePhoto = (id, file) =>
  request(profilePath(id, '/avatar'), { method: 'PUT', headers: { 'Content-Type': file.type }, body: file });
export const clearProfilePhoto = (id) => request(profilePath(id, '/avatar'), { method: 'DELETE' });
// Scarica da YouTube la foto di un canale (solo su richiesta).
export const fetchChannelPhoto = (channelKey) =>
  request(`/api/channels/${encodeURIComponent(channelKey)}/avatar/fetch`, { method: 'POST' });
export const getProfileIdForChannel = (channelKey) =>
  request(`/api/channels/${encodeURIComponent(channelKey)}/profile`);

export const listSources = () => request('/api/sources');
export const addSource = (url) => request('/api/sources', { method: 'POST', body: JSON.stringify({ url }) });
export const removeSource = (id) => request(`/api/sources/${encodeURIComponent(id)}`, { method: 'DELETE' });
// Regole della fonte: { checkEvery, autoDownload, quality }; includeExisting
// accoda anche i video già presenti e non scaricati.
export const setSourceRules = (id, rules, includeExisting = false) =>
  request(`/api/sources/${encodeURIComponent(id)}/rules`, { method: 'PATCH', body: JSON.stringify({ rules, includeExisting }) });
// Un job di controllo per fonte (o per tutte): risponde con { jobs: [{ sourceId, jobId }] }.
export const syncSources = (sourceId) =>
  request('/api/sync', { method: 'POST', body: JSON.stringify(sourceId ? { sourceId } : {}) });

export const triggerJob = (type, params) =>
  request('/api/jobs', { method: 'POST', body: JSON.stringify({ type, params }) });
export const listJobs = () => request('/api/jobs');
// Attività: tutti i job attivi + i terminati delle ultime 24 ore, e il job di
// download di ogni video (per il progresso sulle card anche dopo un refresh).
export const getActivity = () => request('/api/activity');
// Wizard dei metadati.
export const startMetadataUpdate = ({ videoIds, fields, rules, label }) =>
  request('/api/metadata/update', { method: 'POST', body: JSON.stringify({ videoIds, fields, rules, label }) });
export const listMetadataReviews = () => request('/api/metadata/reviews');
export const resolveMetadataReview = (id, choices, lock = []) =>
  request(`/api/videos/${encodeURIComponent(id)}/review`, { method: 'POST', body: JSON.stringify({ choices, lock }) });
export const setVideoField = (id, field, value) =>
  request(`/api/videos/${encodeURIComponent(id)}/fields`, { method: 'PATCH', body: JSON.stringify({ field, value }) });
export const setFieldLock = (id, field, locked) =>
  request(`/api/videos/${encodeURIComponent(id)}/locks`, { method: 'POST', body: JSON.stringify({ field, locked }) });
export const restoreHistory = (id, entryId) =>
  request(`/api/videos/${encodeURIComponent(id)}/history/${encodeURIComponent(entryId)}/restore`, { method: 'POST' });
export const getJob = (id) => request(`/api/jobs/${encodeURIComponent(id)}`);
export const deleteJob = (id) => request(`/api/jobs/${encodeURIComponent(id)}`, { method: 'DELETE' });
// Interruzione manuale di un job running/queued (M51): solo downloadSingle/downloadPending la supportano.
export const cancelJob = (id) => request(`/api/jobs/${encodeURIComponent(id)}/cancel`, { method: 'POST' });
export const clearJobs = () => request('/api/jobs', { method: 'DELETE' });

export const reorganizeLibrary = (dryRun) =>
  request('/api/library/reorganize', { method: 'POST', body: JSON.stringify({ dryRun }) });

// Backup: il download avviene via link diretto (<a href={BACKUP_URL}>), così il
// browser scarica il .zip con il nome dato dall'header Content-Disposition.
export const BACKUP_URL = apiUrl('/api/backup');
// Ripristino: invia il file .zip grezzo (Content-Type application/zip). Il
// server salva una copia di sicurezza e sostituisce i file; richiede riavvio.
export const restoreBackup = (file) =>
  request('/api/backup/restore', {
    method: 'POST',
    headers: { 'Content-Type': 'application/zip' },
    body: file
  });

// Impostazioni lette dal server: libreria, cookie, qualità, parallelismo.
export const getConfig = () => request('/api/config');

// Qualità predefinita dei download (stesso menu della CLI): { kind, height }
// come ricevuto da getConfig().qualityLevels.
export const setDefaultQuality = ({ kind, height }) =>
  request('/api/config/quality', { method: 'POST', body: JSON.stringify({ kind, height }) });

// Download/job in parallelo (stesso menu della CLI, default 1): alzarlo fa
// partire subito quelli in coda, abbassarlo non interrompe quelli in corso.
// Lingue delle tracce extra scaricate con ogni video: [{ code, audio, subtitles }].
export const setLanguagesConfig = (languages) =>
  request('/api/config/languages', { method: 'POST', body: JSON.stringify({ languages }) });

export const setParallel = (parallel) =>
  request('/api/config/parallel', { method: 'POST', body: JSON.stringify({ parallel }) });

// Cookie YouTube (<config>/cookies.txt): corpo grezzo del file .txt, nessun riavvio richiesto.
export const uploadCookies = (text) =>
  request('/api/config/cookies', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: text });
export const deleteCookies = () => request('/api/config/cookies', { method: 'DELETE' });
