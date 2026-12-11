// The foreground is sampled on key-down, before showing a sheet can change it.
export type KeyboardPlace = 'terminal' | 'field' | 'none';
export function speechLanding(front: boolean, keyboard: KeyboardPlace) {
  return front && keyboard !== 'none' ? keyboard : 'sheet';
}

// A transcript is text. Tabs, line breaks and terminal control bytes must never act as keys.
export const terminalWords = (words: string) => words.replace(/[\x00-\x1f\x7f-\x9f\u2028\u2029]+/g, ' ').trim();
