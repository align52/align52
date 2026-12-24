// The kit: the shared pieces of the board of pages. Import every piece from here (this module brings kit.css with it;
// the page also needs tokens.css, parts.css, draw/draw.css and craft/craft.css, as the workspace page has them).
// A place that uses a piece gives it facts and handlers and nothing else: no colour, no size, no radius, no shadow,
// no new style rule, no class of its own on a kit element, and no mark drawn by hand. What a piece lacks is added
// here, with its state in the gallery (gallery/gallery.tsx, /kit.html in the dev build), never beside it.
// Every piece in every state: `node scripts/kit-shots.cjs --out <folder>`. Its rules: `node scripts/kit-check.cjs`.
import './kit.css';

export { Mark, makerColour } from './mark.tsx';
export { ChangedSign, STATE_WORDS, StateSign, type PageState } from './state.tsx';
export { Name, PlainName } from './name.tsx';
export { Key, type KeyRank } from './key.tsx';
export { RowSurface, ListRow, Row, RowList, type GiveSession, type RowProps } from './rows.tsx';
export { DitherField, Field, FieldSurface, type FieldProps, type FieldSize, type FieldSurfaceProps } from './field.tsx';
export { Cells, Dither, fillOf, useDissolve, useRaster, type Fill } from './fill.tsx';
export { PageFrame, PageHeader, PageTabFrame, PageTabHead, Thumb, type PageFacts, type PageSection, type PageTabFacts } from './page.tsx';
export { NotePaper } from './note-paper.tsx';
export { Tile, type TileProps } from './tile.tsx';
export { Thread, Threads, type ThreadKind } from './threads.tsx';
export { BinCount, TOOLS, ToolRail, type Tool } from './rail.tsx';
export { renderCodeOutput } from './code-output.ts';
export { CodeOutput } from './code-output-view.tsx';
export { DrawingSurface } from './drawing-surface.tsx';
export { PreviewPane, PreviewSplit } from './preview.tsx';
