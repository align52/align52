import { Loading } from '../signs/index.tsx';
// “Settings › Models”, board 16. Each preference applies to every window's pickers.
import { useEffect, useState } from 'preact/hooks';
import type { ModelChoices, ModelSettings } from '../../../core/proto/protocol.ts';
import { agentName, call, fail, pref, records, runs } from '../page.ts';
import { localAgents } from '../model-options.ts';
import { Row, FailedRow, Switch, MenuChip } from './form.tsx';
import { OwnRow, SignIn } from './consent.tsx';

export function ModelsPane() {
  const [settings, setSettings] = useState<ModelSettings>();
  const [readError, say] = useState('');
  const [attempt, retry] = useState(0);
  const [models, setModels] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const local = pref('own_model'), chat = pref('chatgpt'), stored = pref('model_choices');
  useEffect(() => {
    let current = true;
    say('');
    void call('settings.models', {}).then(value => current && setSettings(value), e => current && say(e instanceof Error ? e.message : String(e)));
    return () => { current = false; };
  }, [stored, local, chat, attempt]);
  useEffect(() => {
    let current = true;
    setModels([]);
    if (local) {
      void call('own_model.list', {address:local.address}).then(r => current && setModels(r.models), () => {});
    }
    localAgents(true);
    return () => { current = false; };
  }, [local?.address, local?.model]);

  const choices = settings?.choices;
  function save(patch: Partial<ModelChoices>) {
    if (!choices || saving) return;
    setSaving(true);
    void call('settings.models', {set:{...choices, ...patch}}).then(setSettings, fail).finally(() => setSaving(false));
  }
  function selectModel(label: string, value: string, change: (model: string) => void) {
    const names = [...new Set([value, ...models])].filter(Boolean);
    return <MenuChip name={label} value={value} options={names.map(name=>({value:name,label:name}))} choose={change} />;
  }
  const agents = localAgents().filter(id => runs(records.agents.get(id)));
  return <>
    <Row name="ChatGPT"><SignIn /></Row>
    <Row name="Local model"><OwnRow /></Row>
    {readError && <FailedRow keys={<button type="button" class="btn" onClick={()=>retry(n=>n+1)}>Read settings again</button>}>{readError}</FailedRow>}
    {!readError && !choices && <Loading label="Reading model settings" />}
    {/* While a choice is written the others wait (save), and every control keeps the keyboard. */}
    {!readError && choices && <div class="model-options" aria-busy={saving}>
      <Row name="Agents on the local model">{local ? <div class="model-jobs">
        {selectModel('Agent model', choices?.agents_model ?? local.model, model => save({agents_model:model}))}
        {agents.map(id => <label key={id}>
          <Switch name={agentName(id)} on={!choices?.disabled_agents.includes(id)} set={on => {
            if (choices) save({disabled_agents:on ? choices.disabled_agents.filter(a => a !== id) : [...choices.disabled_agents, id]});
          }} />{agentName(id)}
        </label>)}
      </div> : <span class="v">No local model</span>}</Row>
    </div>}
  </>;
}
