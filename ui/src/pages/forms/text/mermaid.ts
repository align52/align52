import { diagramPieces, markDiagramNode, renderVector, vectorStill } from './diagram.ts';
import { timeline } from './timeline.ts';
import { getTokens } from './tokens.ts';
import type { PageInput } from './types.ts';

const HEADER = /^(?:(?:flowchart|graph)\b[ \t]+(?:TB|TD|BT|RL|LR)\b(?![ \t]*\{)|(?:stateDiagram(?:-v2)?|sequenceDiagram|erDiagram|timeline|classDiagram|xychart(?:-beta)?)\b)/i;

function diagramSource(source: string) {
  // Comments, init directives and YAML front matter carry no still settings.
  return source.trim()
    .replace(/^---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/, '')
    .replace(/^[ \t]*%%\{[\s\S]*?\}%%[^\r\n]*/gm, '')
    .replace(/^[ \t]*%%[^\r\n]*/gm, '')
    .trim();
}

export const isMermaid = (source: string) => HEADER.test(diagramSource(source));

export function renderMermaid(input: PageInput) {
  return renderVector(input, 'Mermaid', async (source) => {
    const text = diagramSource(source);
    if (!HEADER.test(text)) throw new Error('Expected a Mermaid diagram declaration.');
    if (/^timeline\b/i.test(text)) return timeline(text, input.selector);

    const [{ renderMermaidSVG }, { palette, resolve }] = await Promise.all([
      import('beautiful-mermaid'),
      getTokens(),
    ]);
    const raw = renderMermaidSVG(text, {
      bg: palette.bg, fg: palette.fg, line: palette.drawTie, accent: palette.fg2,
      muted: palette.fg2, surface: palette.node, border: palette.drawLine, font: 'system-ui',
      transparent: true, padding: Number.parseFloat(resolve('--sp3')),
    });
    const entityDiagram = /^erDiagram\b/i.test(text);
    return vectorStill(raw, {
      form: entityDiagram ? 'ft-mermaid ft-mermaid-er' : 'ft-mermaid',
      label: 'Mermaid diagram',
      read(root) {
        // Vendor CSS includes a webfont import and source-selected styles. Use app CSS in the frame.
        root.removeAttribute('style');
        if (entityDiagram) {
          // ER layout reserves 40 units on both sides. Trim only that outer margin.
          const dimensions = root.getAttribute('viewBox')?.split(/\s+/).map(Number);
          if (dimensions?.length === 4 && dimensions.every(Number.isFinite)) {
            const [x, y, width, height] = dimensions as [number, number, number, number];
            const inset = Number.parseFloat(resolve('--sp5'));
            if (width > 2 * inset && height > 2 * inset) {
              root.setAttribute('viewBox', `${x + inset} ${y + inset} ${width - 2 * inset} ${height - 2 * inset}`);
              root.setAttribute('width', String(width - 2 * inset));
              root.setAttribute('height', String(height - 2 * inset));
            }
          }
        }
        const nodes = [...root.querySelectorAll('g[data-id][data-shape], g.actor[data-id], g.entity[data-id], g.class-node[data-id], g.subgraph[data-id]')]
          .filter((node) => !/^state-(?:start|end)$/.test(node.getAttribute('data-shape') ?? ''));
        const ids = nodes.map((node) => node.getAttribute('data-id')!);
        const pieces = diagramPieces(ids);
        const byId = new Map(pieces.map((piece) => [piece.selector, piece]));
        nodes.forEach((node, i) => markDiagramNode(node, byId.get(ids[i]!)!, input.selector));

        for (const element of root.querySelectorAll('*')) {
          element.removeAttribute('style');
          for (const attr of ['fill', 'stroke']) {
            const value = element.getAttribute(attr);
            if (value !== null && !/^(?:none|currentColor|var\(--(?:_[\w-]+|bg)\))$/.test(value)) {
              element.setAttribute(attr, attr === 'stroke' ? 'var(--draw-tie)' : 'var(--draw-node)');
            }
          }
        }
        return pieces;
      },
    });
  });
}
