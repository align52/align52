import tokens from '../../../tokens.css?raw';
import draw from '../../../draw/draw.css?raw';
import craft from '../../../craft/craft.css?raw';
import kit from '../../../kit/kit.css?raw';
import presentation from './presentation.css?raw';

/** The still is a separate document. Give its package markup the same tokens and kit as the window. */
export function styleCodeStill(markup: string) {
  return `<style class="align52-window-tokens">${tokens}\n${draw}\n${craft}\n${kit}\n${presentation}</style>${markup}`;
}
