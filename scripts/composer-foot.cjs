// The foot of the New tab's composer, for the checks that start sessions there.
const assert = require('node:assert/strict');
const agentKey = page => page.locator('.composer-foot').getByRole('button',{name:'Agent',exact:true});
/** The names in the agent list, read by opening and closing it. */
async function agentNames(page) {
  await agentKey(page).click();
  const names = await page.locator('.draft-agents .draft-agent > span').allTextContents();
  await page.keyboard.press('Escape');
  return names;
}
/** Two presses with the pointer. The caret is in the prompt afterwards, so the draft's shortcuts go on working. The only
 *  agent of a machine is chosen already, and its key has nothing to open. */
async function chooseAgent(page, name) {
  await agentKey(page).waitFor();
  if (await page.locator('.draft-tuning[data-only]').count()) return assert.equal(await agentKey(page).locator('.choice-name').innerText(),name);
  await agentKey(page).click();
  await page.locator('.draft-agents').getByRole('menuitemradio').filter({has:page.getByText(name,{exact:true})}).click();
  assert.equal(await agentKey(page).locator('.choice-name').innerText(),name);
  assert.ok(await page.locator('.pane.focus .new-composer textarea').evaluate(el=>el===document.activeElement),'the caret rests in the prompt');
}
module.exports = {agentKey, agentNames, chooseAgent};
