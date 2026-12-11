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
    await wait("!!document.activeElement.matches('#session-sheet textarea')");
    async function cycle(root) {
      const keys = await ask(`(()=>{const rows=[...document.querySelector('${root}').querySelectorAll('button:enabled,input,textarea,[tabindex="0"]')].filter(el=>el.offsetWidth && getComputedStyle(el).visibility==='visible');rows.forEach((el,i)=>el.dataset.testStop=i);return rows.length;})()`);
      assert(keys > 0);
      for (const direction of [1,-1]) for (let i=0;i<keys;i++) {
        const at=Number(await ask('document.activeElement.dataset.testStop'));
        const next=(at+direction+keys)%keys;
        app.send('tabkey workspace'+(direction===-1?' back':''));
        await wait(`document.activeElement.dataset.testStop==='${next}' && !!document.activeElement.closest('${root}')`);
      }
    }
    await cycle('#session-sheet');
    await ask("document.querySelector('#session-sheet .session-project button').click()");
    await wait("!!document.querySelector('.surface-menu[aria-label=Project]')");
    app.send('key workspace Escape');
    await wait("!document.querySelector('.surface-menu[aria-label=Project]') && document.activeElement.matches('#session-sheet .session-project button')");
    app.send('key workspace Escape');
    await wait("!document.querySelector('#session-sheet') && document.activeElement.matches('.bar .newt')");
    console.log('Native Tab and Shift Tab reached every control of the New session sheet, and Escape closed the project list, then the sheet, and restored the key.');
  } finally {await app.quit();}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
