import { diagramPieces, markDiagramNode, renderVector, vectorStill } from './diagram.ts';
import type { PageInput } from './types.ts';

const HEADER = /^(?:(?:\/\/|#)[^\r\n]*(?:\r?\n|$)\s*|\/\*[\s\S]*?\*\/\s*)*(?:strict\s+)?(?:di)?graph\b\s*(?:(?:"(?:\\.|[^"\\])*"|[\w\u0080-\uFFFF]+)\s*)?\{/i;
export const isDot = (source: string) => HEADER.test(source.trimStart());

export function renderDot(input: PageInput) {
  return renderVector(input, 'Graphviz DOT', async (source) => {
    const { Graphviz } = await import('@hpcc-js/wasm-graphviz');
    const engine = await Graphviz.load();
    const graph = engine.read(source);
    let ids: string[];
    let raw: string;
    try {
      ids = graph.nodeNames();
      raw = graph.layout('svg', 'dot');
    } finally {
      graph.delete();
    }
    const pieces = diagramPieces(ids);
    const byId = new Map(pieces.map((piece) => [piece.selector, piece]));
    return vectorStill(raw, {
      form: 'ft-dot',
      label: 'Graphviz diagram',
      read(root) {
        for (const node of root.querySelectorAll('g.node')) {
          const id = node.querySelector('title')?.textContent;
          const piece = id != null ? byId.get(id) : undefined;
          if (piece) markDiagramNode(node, piece, input.selector);
        }
        const viewBox = root.getAttribute('viewBox')?.trim().split(/\s+/);
        if (viewBox?.length === 4) {
          root.setAttribute('width', viewBox[2]!);
          root.setAttribute('height', viewBox[3]!);
        }
        for (const el of root.querySelectorAll('*')) {
          const group = el.closest('g.node, g.edge, g.cluster, g.graph');
          const fill = el.getAttribute('fill');
          const stroke = el.getAttribute('stroke');
          const text = el.localName === 'text';
          const edge = group?.classList.contains('edge');
          const node = group?.classList.contains('node');
          el.removeAttribute('style');
          if (fill !== null && fill !== 'none') {
            el.setAttribute('fill', text ? 'var(--fg)' : edge ? 'var(--draw-tie)' : node ? 'var(--draw-node)' : 'none');
          }
          if (stroke !== null && stroke !== 'none' && stroke !== 'transparent') {
            el.setAttribute('stroke', edge ? 'var(--draw-tie)' : 'var(--draw-line)');
          }
          if (text) el.setAttribute('fill', 'var(--fg)');
        }
        return pieces;
      },
    });
  });
}
