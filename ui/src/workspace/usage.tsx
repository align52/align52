import { Key as ActionKey } from '../kit/key.tsx';
// “Settings › Agents”. Usage is read only while the agent list is visible.
// One shared read carries every plan. A reset, a new session reading or the service's own reading of the agents'
// files (`glance.usage`) refreshes the figures.
import { useEffect, useState } from 'preact/hooks';
import type { PlanUsage } from '../../../core/proto/protocol.ts';
import { call, records, serves } from './model.ts';
import { Failed } from '../signs/index.tsx';

export function useUsage() {
  const [rows, setRows] = useState<PlanUsage[]>([]);
  const [error, failed] = useState('');
  const [attempt, retry] = useState(0);
  const [busy, reading] = useState(false);
  const revision = [...records.sessions.values()].map(s => s.rev).join(',') + ';' + (records.glance?.usage ?? 0);
  useEffect(() => {
    let here = true, timer: number | undefined;
    if (!serves('agents.usage')) return;
    reading(true);
    void call('agents.usage', {}).then(values => {
      if (!here) return;
      setRows(values);
      failed('');
      const ends = values.flatMap(v => v.resets && v.resets > Date.now() ? [v.resets] : []);
      if (ends.length) timer = window.setTimeout(() => retry(n => n + 1), Math.min(2147483647, Math.min(...ends) - Date.now() + 1));
    }, e => { if (here) failed(e instanceof Error ? e.message : String(e)); })
      .finally(() => { if (here) reading(false); });
    return () => { here = false; clearTimeout(timer); };
  }, [attempt, revision]);
  return { rows, error, busy, retry: () => retry(n => n + 1) };
}

function resetLabel(timestamp: number, today = new Date()) {
  const reset = new Date(timestamp);
  if (reset.toDateString() === today.toDateString()) {
    return 'Resets at ' + reset.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  }
  const week = new Date(today);
  week.setDate(week.getDate() + 7);
  const options: Intl.DateTimeFormatOptions = reset > today && reset < week
    ? { weekday: 'long' } : { month: 'short', day: 'numeric', year: reset.getFullYear() === today.getFullYear() ? undefined : 'numeric' };
  return 'Resets on ' + reset.toLocaleDateString(undefined, options);
}

export function Usage({agent, usage, expanded = false}: {agent:string; usage:ReturnType<typeof useUsage>; expanded?:boolean}) {
  if (usage.error) return <span class="agent-usage"><Failed as="span">{usage.error}</Failed>
    <ActionKey type="button" class="btn" disabled={usage.busy} onClick={usage.retry}>Read usage again</ActionKey></span>;
  const rows = usage.rows.filter(v => v.agent === agent);
  if (!rows.length) return null;
  const values = rows.map(v => {
    const unit = v.unit === 'percent' ? '%' : ' ' + v.unit;
    return v.used.toLocaleString() + (v.limit === null ? '' : ' / ' + v.limit.toLocaleString()) + unit;
  });
  const full = rows.map((v,i) => [v.plan, values[i], v.resets && resetLabel(v.resets)].filter(Boolean).join(' — ')).join(', ');
  if (expanded) return <span class="usage-detail">{rows.map((row, i) =>
    <span class="usage-window" key={row.plan + i}><span>{row.plan} {values[i]}</span>
      {row.resets && <span>{resetLabel(row.resets)}</span>}</span>)}</span>;
  const first = rows[0]!;
  return <span class="agent-usage" tabIndex={0} aria-label={full} title={full}>
    {first.unit === 'percent' && <i class="plan-meter" aria-hidden="true" style={{'--used': Math.max(0, Math.min(100, first.used)) + '%'}} />}
    {values[0]}
  </span>;
}
