// Confirm only the provider's folder-trust choice, in the disposable checkout.
async function trustQuestion(page, agent, project) {
  const name = agent === 'claude' ? 'Claude Code' : 'Codex';
  await page.waitForFunction(({agent,project,name}) => {
    const s = [...__ws.records.sessions.values()].find(s=>s.agent===agent && s.project_id===project);
    return s?.turn === 0 &&
      [...__ws.records.questions.values()].some(q=>q.session_id===s.id && q.state==='open' &&
        q.reply_via==='terminal' && q.prompt===name+' is asking whether to trust this folder');
  }, {agent,project,name}, {timeout:45000});
  const key = page.getByRole('button',{name:'Answer in '+name+'’s terminal'});
  await key.waitFor();
  return key;
}

async function confirmTrust(page, agent, project) {
  const name = agent === 'claude' ? 'Claude Code' : 'Codex';
  await (await trustQuestion(page,agent,project)).click();
  await page.waitForFunction(({agent,project}) => {
    const s = [...__ws.records.sessions.values()].find(s=>s.agent===agent && s.project_id===project);
    const term = __ws.engines.get(s.terminal_id)?.term;
    if (!term || s.turn !== 0) return false;
    const b = term.buffer.active;
    const lines = Array.from({length:term.rows}, (_,i)=>b.getLine(b.baseY+i)?.translateToString(true).trim() || '');
    if (agent === 'codex') {
      if (!lines.some(l=>/^[›❯>]\s*(?:1\.\s*)?Trust and continue\b/i.test(l))) return false;
    } else {
      const choices = lines.filter(l=>/^(?:❯\s+)?(?:No, exit|Yes, I trust this folder)$/.test(l));
      if (choices.length !== 2) return false;
      if (!choices.some(l=>/^❯\s+Yes/.test(l))) {
        if (choices.some(l=>/^❯\s+No/.test(l))) term.input(choices[0].startsWith('❯')?'\x1b[B':'\x1b[A',true);
        return false;
      }
    }
    term.input('\r',true);
    return true;
  }, {agent,project}, {timeout:20000,polling:150});
  if (agent==='codex') {
    // When the project hooks were hidden until folder trust, leave them disabled.
    await page.waitForFunction(({agent,project})=>{
      const s=[...__ws.records.sessions.values()].find(s=>s.agent===agent && s.project_id===project);
      const term=s && __ws.engines.get(s.terminal_id)?.term;
      if (!term) return false;
      const b=term.buffer.active;
      const lines=Array.from({length:term.rows},(_,i)=>b.getLine(b.baseY+i)?.translateToString(true).trim() || '');
      if (s.turn>0) return true;
      if (![...__ws.records.questions.values()].some(q=>
          q.session_id===s.id && q.state==='open' && q.prompt==='Codex is asking you to review hooks')) return false;
      if (!lines.includes('Hooks need review') || !lines.some(l=>l.includes("3. Continue without trusting (hooks won't run)"))) return false;
      if (lines.some(l=>/^› 3\. Continue without trusting/.test(l))) {
        term.input('\r',true);
        return true;
      }
      if (lines.some(l=>/^› [12]\. (?:Review hooks|Trust all and continue)$/.test(l))) term.input('\x1b[B',true);
      return false;
    },{agent,project},{timeout:20000,polling:150});
  }
  console.log('WINDOW '+name+' trust question shown at turn zero. Confirmed folder trust.');
}
// The two proof drivers compare what reached the CLI boundary while its trust question is still open.
const quotedPrompt = `--"Grüße" '雪'
second line`;
module.exports = {confirmTrust, trustQuestion, quotedPrompt};
