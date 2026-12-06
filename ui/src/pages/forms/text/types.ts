// The same registry and still shape as the code forms. The frame awaits a renderer
// so large drawing engines can load when the first page of that form is opened.
export interface PageInput {
  file: string;
  bytes: Uint8Array;
  selector?: string;
  firstLine?: number;
}

export interface Piece {
  /** Portable address segment. */
  name: string;
  /** Stable source identity even when the service renames the address. */
  selector: string;
}

export interface Still {
  markup: string;
  pieces: Piece[];
  title?: string;
  error?: string;
}

export type Renderer = (input: PageInput) => Still | Promise<Still>;

export interface Form {
  render: Renderer;
  /** Lowercase suffixes including the leading dot. Long suffixes are intentional. */
  extensions: readonly string[];
  /** A source signature for files without a form-specific extension. */
  content: (text: string, file: string) => boolean;
}

export interface ContentSign {
  readonly test: (text: string, file?: string) => boolean;
  readonly description: string;
}

/** Intermediate output of the byte-only renderers whose selectors use portable slugs. */
export type FormOutput = Omit<Still, 'pieces'> & { pieces: readonly string[] };
