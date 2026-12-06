import { diagramPieces, markDiagramNode, vectorStill } from './diagram.ts';
import { escapeHtml } from './slug.ts';
import { getTokens } from './tokens.ts';

interface Period {
  name: string;
  events: string[];
}

interface Section {
  name: string;
  periods: Period[];
}

function readTimeline(source: string) {
  const sections: Section[] = [];
  let section: Section | undefined;
  let period: Period | undefined;
  let title = '';
  for (const raw of source.split(/\r?\n/).slice(1)) {
    const line = raw.trim();
    if (!line || /^(?:accTitle|accDescr)\s*:/.test(line)) continue;
    if (/^title\s+/i.test(line)) {
      title = line.replace(/^title\s+/i, '');
    } else if (/^section\s+/i.test(line)) {
      section = { name: line.replace(/^section\s+/i, ''), periods: [] };
      sections.push(section);
      period = undefined;
    } else {
      const [name = '', ...events] = line.split(/\s*:\s+/);
      if (line.startsWith(':')) {
        if (!period) throw new Error('A timeline event needs a preceding period.');
        period.events.push(...line.slice(1).trim().split(/\s*:\s+/).filter(Boolean));
      } else {
        if (!section) {
          section = { name: '', periods: [] };
          sections.push(section);
        }
        if (period?.name !== name) {
          period = { name, events: [] };
          section.periods.push(period);
        }
        period.events.push(...events.filter(Boolean));
      }
    }
  }
  if (!sections.some(({ periods }) => periods.length)) throw new Error('Expected at least one timeline period.');
  return { title, sections };
}

/** A vertical vector timeline keeps the periods in reading order in a narrow pane. */
export async function timeline(source: string, selected: string | undefined) {
  const { title, sections } = readTimeline(source);
  const { resolve } = await getTokens();
  const space = (n: number) => Number.parseFloat(resolve(`--sp${n}`));
  const inset = space(3);
  const lineHeight = space(4);
  const periodX = inset + space(4);
  const eventX = periodX + space(3);
  const width = space(7) * 6 + space(5);
  const vector: string[] = [];
  let y = inset + lineHeight;

  function words(value: string, x: number, colour: string, heading = false) {
    const entries = value.split(/<br\s*\/?>|\n/i);
    const capacity = Math.floor((width - x - inset) / (heading ? space(2) : space(2) - space(1) / 2));
    const lines: string[] = [];
    for (const entry of entries) {
      let line = '';
      for (const word of entry.trim().split(/\s+/)) {
        if (line && [...line, ...word].length + 1 > capacity) {
          lines.push(line);
          line = '';
        }
        const chars = [...word];
        while (chars.length > capacity) lines.push(chars.splice(0, capacity).join(''));
        line = line ? `${line} ${chars.join('')}` : chars.join('');
      }
      lines.push(line);
    }
    for (const line of lines) {
      vector.push(`<text x="${x}" y="${y}" fill="var(${colour})" style="font:var(${heading ? '--f-title' : '--f-text'})">${escapeHtml(line)}</text>`);
      y += lineHeight;
    }
  }

  if (title) {
    words(title, inset, '--fg', true);
    y += space(2);
  }
  const trackTop = y - lineHeight;
  const ids = sections.flatMap(({ periods }) => periods.map(({ name }) => name));
  const pieces = diagramPieces(ids);
  const byId = new Map(pieces.map((piece) => [piece.selector, piece]));
  let periodIndex = 0;
  for (const section of sections) {
    if (section.name) {
      words(section.name, periodX, '--fg2', true);
      y += space(1);
    }
    for (const period of section.periods) {
      vector.push(`<g id="period-${periodIndex++}"><line x1="${inset}" x2="${inset + space(2)}" y1="${y - space(1)}" y2="${y - space(1)}" stroke="var(--draw-tie)"/>`);
      words(period.name, periodX, '--fg', true);
      for (const event of period.events) words(event, eventX, '--fg2');
      vector.push('</g>');
      y += space(2);
    }
  }
  vector.unshift(`<line x1="${inset}" x2="${inset}" y1="${trackTop}" y2="${y - lineHeight}" stroke="var(--line2)"/>`);
  const raw = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${y}" viewBox="0 0 ${width} ${y}">${vector.join('')}</svg>`;
  return vectorStill(raw, {
    form: 'ft-timeline',
    label: title || 'Mermaid timeline',
    read(root) {
      ids.forEach((id, i) => {
        const node = root.querySelector(`#period-${i}`);
        if (node) markDiagramNode(node, byId.get(id)!, selected);
      });
      return pieces;
    },
  });
}
