const speakerType = 'application/x-align52-speaker';
export const speaker = (data: DataTransfer) => data.getData(speakerType) || null;

export function dragWords(event: DragEvent, words: string, agent?: string | null) {
  const data = event.dataTransfer;
  if (!data || !words.trim()) return;
  data.effectAllowed = 'copy';
  data.setData('text/plain', words);
  if (agent) data.setData(speakerType, agent);
}
