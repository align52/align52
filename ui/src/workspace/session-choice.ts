/** A model as the service reports it; `more` puts it under the agent's own “More models”. */
export interface ModelOption { id:string; label:string; efforts?:string[]; more?:boolean }

export interface AgentChoices {
  models: ModelOption[];
  efforts?: string[];
  default_model?: string | null;
  default_effort?: string | null;
  read: number;
}

export interface SessionPick { model?: string; effort?: string }

export function modelEfforts(choices: AgentChoices, model?: string) {
  const own = choices.models.find(m => m.id === model)?.efforts;
  return own?.length ? own : choices.efforts ?? [];
}

// Providers may omit intermediate ranks or use their own names. For the latter,
// keep the nearest ordinal in the old list when it contains the new candidates.
const ranks = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'];
export function nearestEffort(levels: string[], wanted?: string, previous: string[] = []) {
  if (!wanted || levels.includes(wanted)) return wanted;
  const order = previous.includes(wanted) && levels.every(v => previous.includes(v)) ? previous : ranks;
  const rankOf = (level: string) => order === ranks ? ranks.indexOf(level.toLowerCase()) : order.indexOf(level);
  const rank = rankOf(wanted);
  if (rank < 0) return undefined;
  const distance = (v: string) => Math.abs(rankOf(v) - rank);
  return levels.filter(v => rankOf(v) >= 0).sort((a,b) => distance(a) - distance(b))[0];
}

export function sessionChoice(choices?: AgentChoices, saved: SessionPick = {}, picked: SessionPick = {}) {
  const models = choices?.models ?? [];
  const model = [picked.model, saved.model, choices?.default_model].find((id): id is string => !!id && models.some(m => m.id === id));
  const levels = choices ? modelEfforts(choices, model) : [];
  // A model change already carried the old level forward if compatible.
  const wanted = picked.effort ?? (picked.model ? undefined : saved.effort);
  const effort = [wanted, choices?.default_effort, nearestEffort(levels, wanted ?? choices?.default_effort ?? undefined)]
    .find((v): v is string => v != null && levels.includes(v));
  const args: SessionPick = {};
  if (model && (model === picked.model || model !== choices?.default_model)) args.model = model;
  if (effort && (effort === picked.effort || effort !== choices?.default_effort)) args.effort = effort;
  return {model, effort, levels, args};
}

export function switchModel(choices: AgentChoices, model: string, current: ReturnType<typeof sessionChoice>, picked: SessionPick): SessionPick {
  const levels = modelEfforts(choices, model);
  if (current.effort && levels.includes(current.effort)) {
    const inherited = current.effort === choices.default_effort && current.effort !== picked.effort;
    return inherited ? {model} : {model, effort:current.effort};
  }
  const usual = choices.default_effort;
  const nearest = nearestEffort(levels, current.effort, current.levels);
  return {model, effort: usual && levels.includes(usual) ? undefined : nearest};
}

/** The agent's main models, then its “More models”, open once revealed or while one of them is chosen. */
export function modelList(choices: AgentChoices, revealed: boolean, chosen?: string) {
  const main = choices.models.filter(m => !m.more), more = choices.models.filter(m => m.more);
  return {main, more, open: more.length > 0 && (revealed || more.some(m => m.id === chosen))};
}

/** The slider's points sit `inset` pixels in from both ends, evenly apart: the point nearest a place on the track,
 * as a fraction of the room between the outer points, and the fraction a pointer at `x` stands at. */
export function sliderPlace(x: number, left: number, width: number, inset = 5) {
  return Math.max(0, Math.min(1, (x - left - inset) / Math.max(1, width - 2 * inset)));
}
export function nearestPoint(place: number, count: number) {
  return count < 2 ? 0 : Math.round(place * (count - 1));
}
