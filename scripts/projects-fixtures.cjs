// Fixture records for first start and Settings › Projects (ui/src/workspace/projects.tsx), built on
// instrument-fixtures.cjs `scene`. Invented names only, in folders under /Users/someone.
const { scene } = require('./instrument-fixtures.cjs');

const HOME = '/Users/someone';

/** A first start with no folder open and nothing sent. */
function bare(now) {
  const r = scene('first', { now });
  return { ...r, thoughts: [], projects: r.projects.filter((p) => p.kind === 'scratch') };
}

function projects(name, { now = Date.now() } = {}) {
  if (name === 'first-agents') return bare(now);
  const base = scene('normal', { now });
  const P = base.ids.projects;
  const where = { [P.cuegrid]: `${HOME}/projects/cuegrid`, [P.fieldnotes]: `${HOME}/projects/fieldnotes`, [P.ledger]: `${HOME}/work/ledger-api` };
  base.projects = base.projects.map((p) => (where[p.id] ? { ...p, folder: where[p.id] } : p));
  return base;
}

module.exports = { projects };
