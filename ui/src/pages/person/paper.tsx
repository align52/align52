import type { BoardPage, PagePlace } from '../../../../core/proto/protocol.ts';
import type { Tool } from '../../kit/index.ts';

/** A sketch the person draws on the board, new at a place or opened from its page. */
export interface Paper {
  id: number;
  place: PagePlace;
  area?: string;
  tool: Tool;
  source?: string;
  page?: BoardPage;
  original?: string;
}
