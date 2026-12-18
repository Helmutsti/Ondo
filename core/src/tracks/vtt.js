// I sottotitoli automatici di YouTube sono "rolling": ogni cue ripete la riga
// del precedente e porta tag di tempo in riga. Nel player risultano
// duplicati e tremolanti, quindi li si ripulisce al salvataggio.
export function cleanAutoVtt(text) {
  const blocks = text.replace(/\r\n?/g, '\n').split(/\n{2,}/);
  const out = [];
  let prevLines = [];
  for (const block of blocks) {
    const lines = block.split('\n');
    const t = lines.findIndex(l => l.includes('-->'));
    if (t < 0) {
      // intestazione (WEBVTT, Kind, Language) o NOTE/STYLE: invariata
      if (block.trim()) out.push(block.trim());
      continue;
    }
    const textLines = lines.slice(t + 1)
      .map(l => l.replace(/<\d{2}:\d{2}(?::\d{2})?\.\d{3}>|<\/?c(?:\.[^>]*)?>/g, '').trim())
      .filter(Boolean);
    const fresh = textLines.filter(l => !prevLines.includes(l));
    prevLines = textLines;
    if (fresh.length) out.push([...lines.slice(0, t + 1), ...fresh].join('\n'));
  }
  return out.join('\n\n') + '\n';
}
