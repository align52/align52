// “Frames”. Exercise the Mac web view's own Tab key with a disposable home.
const assert = require('node:assert/strict');
const {launch, DEBUG} = require('./app-driver.cjs');
async function main() {
  const app = await launch({exe:DEBUG, fixture:true, prefs:{setup_hidden:true, agent:'fixture',motion_ambient:'still'}});
  const ask = expression => app.ask('workspace',expression,undefined,6000);
  const wait = async expression => assert(await app.until('workspace',expression,'true',8),expression);
  try {
    await wait('!!window.__ws && __ws.ui.ready');
    await app.prepare();
    await ask("(document.querySelector('.bar .newt').focus(), document.querySelector('.bar .newt').click(), true)");
    await wait("!!document.activeElement.matches('.new-composer textarea')");
    app.send('tabkey workspace');
    await wait("!!document.activeElement.closest('.new-composer footer')");
    app.send('tabkey workspace back');
    await wait("document.activeElement.matches('.new-composer textarea')");
    await ask("document.querySelector('.draft-head [aria-label=Project]').click()");
    await wait("!!document.querySelector('.surface-menu[aria-label=Project]')");
    app.send('key workspace Escape');
    await wait("!document.querySelector('.surface-menu[aria-label=Project]') && document.activeElement.matches('.draft-head [aria-label=Project]')");
    app.send('key workspace Escape');
    await wait("!document.querySelector('.new-composer') && document.activeElement.matches('.bar .newt')");
    console.log('Native Tab reaches Start, Shift Tab returns to the prompt and Escape backs out of the list and the draft.');
  } finally {await app.quit();}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
