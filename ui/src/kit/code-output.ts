import { escapeText } from '../pages/markup.ts';

/** The output fragment can contain a notebook's rich MIME output. Paint the
 * entire result in a script-disabled StillFrame, including gallery examples. */
export function renderCodeOutput(source: string, outputMarkup = '', status = '', failed = false) {
  const message = status
    ? '<p' + (failed ? ' class="kit-code-error"' : '') + '>' + escapeText(status) + '</p>'
    : '';
  return (
    '<article class="kit-code-output"><pre><code>' +
    escapeText(source) +
    '</code></pre>' +
    (outputMarkup || message ? '<section><h3>Output</h3>' + outputMarkup + message + '</section>' : '') +
    '</article>'
  );
}
