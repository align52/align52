// Terminals opened by the installed app carry both the address of the
// person's service and credentials for it. Never pass either to a fixture.
function clearSession(env = process.env) {
  for (const key of ['ALIGN52_DATA','ALIGN52_SOCKET','ALIGN52_TOKEN','ALIGN52_SHIMS','ALIGN52_PAGES_EXE'])
    delete env[key];
  return env;
}

module.exports = { clearSession };
