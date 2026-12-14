// the open package with wait:true, which is how a tool learns of a failed opener
import open from 'open';
try { const p = await open('https://example.com/a52?x=1&y=2', { wait: true }); console.log('open(wait) resolved; spawnfile:', p.spawnfile, 'exit', p.exitCode); } catch (e) { console.log('open(wait) threw:', e.message); }
