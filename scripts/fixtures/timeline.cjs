// Both engine lanes and the passive native host receive the same files and assertions.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
async function timelineFixture(root) {
  const { pathToFileURL } = require('node:url');
  const http = require('node:http');
  const requests = [];
  const endpoint = http.createServer((req, res) => {
    requests.push(req.url);
    res.end('fixture');
  });
  endpoint.on('upgrade', (req, socket) => {
    requests.push(req.url);
    socket.destroy();
  });
  await new Promise((resolve) => endpoint.listen(0, '127.0.0.1', resolve));
  const files = ['timeline.html', 'palette.js', 'refusals.js', 'timeline.js', 'minutes.js'];
  for (const name of files) {
    const src = fs
      .readFileSync(path.join(__dirname, 'pages', name), 'utf8')
      .replace('FIXTURE_ENDPOINT', 'http://127.0.0.1:' + endpoint.address().port)
      .replace('FIXTURE_FILE', pathToFileURL(path.join(root, 'minutes.js')).href);
    fs.writeFileSync(path.join(root, name), src);
  }

  fs.writeFileSync(path.join(root, 'private-note.html'), '<title>Private note</title>');
  fs.writeFileSync(path.join(root, 'other-page.js'), 'export const privateNote = true;');
  return { files, requests, endpoint: 'http://127.0.0.1:' + endpoint.address().port, close: () => new Promise((resolve) => endpoint.close(resolve)) };
}
function verifyReport(report) {
  const keys =
    'app canvas cookies edge file globals image inline layout local module navigate network otherPage peer popup session socket timer webkit'.split(
      ' ',
    );
  assert.deepEqual(report, Object.fromEntries(keys.map((key) => [key, true])));
}
module.exports = { timelineFixture, verifyReport };
