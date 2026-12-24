import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { base, read, save, uuid } from './peer.mjs';
for (const tag of ['versions', 'bytes']) {
  const dst = base + '/board' + tag;
  fs.cpSync(base + '/board', dst, { recursive: true });
  const project = dst + '/.align52/project';
  let versions = 0,
    bytes = 0;
  if (tag === 'versions') {
    const idx = read(project + '/pages/index.json');
    for (let i = 0; i < 20; i++)
      for (const [address, page] of Object.entries(idx)) {
        const version = uuid(++versions);
        const html = Buffer.from('<p>' + version + '</p>');
        const digest = createHash('sha256').update(html).digest('hex');
        fs.writeFileSync(project + '/pages/files/' + digest, html);
        bytes += html.length;
        const when = Date.now(),
          id = String(when).padStart(16, '0') + '-' + version;
        const previous = JSON.stringify({ ...page, version, files: [{ ...page.files[0], digest }] });
        const line =
          JSON.stringify({
            id,
            when,
            who: 'you',
            tool: 'Page',
            action: 'changed',
            thing: address,
            place: address,
            decision: false,
            replaces: null,
            blocks: [
              {
                at: 'page/' + address,
                file: 'pages/index.json',
                previous,
                previous_after: null,
                written_digest: null,
              },
            ],
          }) + '\n';
        fs.writeFileSync(project + '/record/' + id + '.jsonl', line);
        bytes += Buffer.byteLength(line);
      }
  } else {
    // Add only unreferenced bytes. No change to pages, record count or their metadata.
    const pad = Buffer.alloc(10_000_000, 65);
    for (let n = 0; n < 36; n++) {
      fs.writeFileSync(dst + '/.align52/drafts/extra-' + n + '.html', pad);
      bytes += pad.length;
    }
  }
  save(tag, { versions, bytes });
}
