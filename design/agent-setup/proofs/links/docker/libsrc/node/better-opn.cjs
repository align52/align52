// three-line test of the better-opn package
require('better-opn')('https://example.com/a52?x=1&y=2').then(p => console.log('better-opn resolved:', p && p.spawnfile, p && JSON.stringify(p.spawnargs)), e => console.log('better-opn threw', e.message));
