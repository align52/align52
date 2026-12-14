// three-line test of the opener package
const p = require('opener')('https://example.com/a52?x=1&y=2');
console.log('opener spawnfile:', p.spawnfile, JSON.stringify(p.spawnargs)); p.on('error', e => console.log('opener error', e.message)); p.on('exit', c => console.log('opener exit code', c));
