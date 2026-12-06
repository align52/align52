export type ScratchLabel = { color: number, x: number, y: number, text: string, };
export type ScratchPad = { drawing: string, part: string, caption: string, names: Array<string>, colors: Array<string>, strokes: Array<ScratchStroke>, labels: Array<ScratchLabel>, shapes: Array<ScratchShape>, version: number, };
export type ScratchShape = { kind: ShapeKind, color: number, weight: number, x: number, y: number, w: number, h: number, text: string, };
export type ScratchStroke = { color: number,
/**
 * 1 to 3 (thin, medium, bold); missing means the medium weight.
 */
weight?: number, points: Array<[number, number]>, };
export type ShapeKind = "line" | "arrow" | "box" | "ellipse" | "diamond" | "text";
