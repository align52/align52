// three-line test of the open package
import open from 'open';
try { const p = await open('https://example.com/a52?x=1&y=2'); console.log('open resolved; spawnfile:', p.spawnfile, 'args:', JSON.stringify(p.spawnargs)); p.on('exit', c => console.log('opener exit code', c)); p.on('error', e => console.log('opener error', e.message)); } catch (e) { console.log('open threw:', e.message); }
