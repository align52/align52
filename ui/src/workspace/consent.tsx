import { Key as ActionKey } from '../kit/key.tsx';
import { Key as Action } from '../kit/index.ts';
import { Failed, Loading } from '../signs/index.tsx';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { type Local, local, model, watch } from '../speech/local.ts';
import { call, fail, loadTerms, open, page, serves, pref, redraw, terms } from './model.ts';
import { Choice, MenuChip, Row } from './form.tsx';

import { type Act, Frame } from './sheets.tsx';
import { HERE, KEYS_KEPT } from '../system.ts';

const said = (e: unknown) => (e instanceof Error ? e.message : String(e));

const SERVICES = [
  { name: 'OpenAI', server: 'https://api.openai.com', model: 'gpt-transcribe' },
  { name: 'Groq', server: 'https://api.groq.com/openai', model: 'whisper-large-v3-turbo' },
] as const;
const LANGUAGES: [string, string][] = [['de', 'German'], ['en', 'English'], ['fr', 'French'], ['es', 'Spanish'], ['it', 'Italian'], ['nl', 'Dutch'], ['pl', 'Polish'], ['pt', 'Portuguese']];
export const serviceName = (server: string) => SERVICES.find((s) => s.server === server)?.name ?? server.replace(/^https?:\/\//, '');
const setKey = (server: string, key: string) => call('key.set', { server, key });

/** A key is only ever written: once stored, all that shows is that one is, and the way to remove it. */
function Key({ server, value, onInput }: { server: string; value?: string; onInput?: (v: string) => void }) {
  const [err, say] = useState('');
  if (pref('keys').includes(server))
    return <><span class="v">Saved {KEYS_KEPT[0]!.toLowerCase()}{KEYS_KEPT.slice(1)}</span><ActionKey type="button" class="btn" onClick={() => void call('key.remove', { server }).catch(fail)}>Remove</ActionKey></>;
  return (
    <>
      <input class="text wide" type="password" aria-label="Key" autocomplete="off" spellcheck={false} maxLength={512} placeholder="Key"
        value={value} onInput={(e) => (say(''), onInput?.(e.currentTarget.value))}
        onKeyDown={(e) => {
          if (e.key !== 'Enter' || onInput || !e.currentTarget.value.trim()) return;
          const field = e.currentTarget;
          void setKey(server, field.value.trim()).then(() => (field.value = ''), (x) => say(said(x)));
        }} />
      {err && <Failed as="span" class="v">{err}</Failed>}
    </>
  );
}

const useLocal = () => void call('delete', { c: 'prefs', id: 'speech_by' }).catch(fail);
// Once its model is here, this Mac is what turns speech into text: the service the person used until then is let go.
watch((now, was) => was?.model === 'fetching' && now.model === 'ready' && pref('speech_by') && useLocal());
/** Which of the two the person is looking at, when it is not the one in use: this Mac while it is being set up. */
let shown: 'local' | '' = '';
const mb = (bytes: number) => `${Math.round(bytes / 1e6)} MB`;
const MODEL = 'Whisper large-v3 turbo';
const WHERE = 'Where your speech becomes text', SPOKEN = 'Languages you speak';

/** "On this Mac": what it needs, how far that is, that it is ready and what it takes, or why it failed. */
function OnThisMac({ l, used }: { l: Local | null; used: boolean }) {
  const [err, say] = useState('');
  const act = (what: 'install' | 'stop' | 'remove') => (say(''), void model(what).catch((e) => say(said(e))));
  if (!l) return <span class="v dim">Checking…</span>;
  if (!l.supported) return <span class="v dim">Not available on this system. Voice needs a speech service here.</span>;
  const part = l.have > 0 && l.have < l.of;
  return (
    <>
      {l.model === 'ready' && <><span class="v">{used ? 'Ready' : 'Ready, not in use'}, {MODEL}, {mb(l.of)}</span><Action onClick={() => act('remove')}>Remove speech model</Action></>}
      {l.model === 'fetching' && (
        <>
          <span class="v" role="status">Downloading {Math.floor((100 * l.have) / l.of)}% of {mb(l.of)}</span>
          <Loading local label="Speech model download" transfer={{ have: l.have, total: l.of, stop: () => act('stop') }} />
        </>
      )}
      {l.model === 'none' && (
        <>
          <span class="v">{part ? `Stopped at ${Math.floor((100 * l.have) / l.of)}% of ${mb(l.of)}` : `Needs a model first: ${MODEL}, ${mb(l.of)}`}</span>
          <ActionKey type="button" class="btn" onClick={() => act('install')}>{part ? 'Resume download' : 'Download model'}</ActionKey>
          {part && <Action onClick={() => act('remove')}>Remove speech model</Action>}
        </>
      )}
      {l.model === 'failed' && (
        <>
          <Failed as="span" class="v">{l.error}</Failed>
          {part && <span class="v">{mb(l.have)} saved</span>}
          <ActionKey type="button" class="btn" onClick={() => act('install')}>{part ? 'Resume download' : 'Try again'}</ActionKey>
          {l.have > 0 && <Action onClick={() => act('remove')}>Remove speech model</Action>}
        </>
      )}
      {err && <Failed as="span" class="v">{err}</Failed>}
    </>
  );
}

/** Settings, "Speech": where what the person says is turned into text, on this Mac or by a service, what each needs,
 *  and the languages they speak. */
export function Speech({ children }: { children?: import('preact').ComponentChildren }) {
  const by = pref('speech_by'), languages = pref('speech_languages'), l = local.now;
  const here = !by || shown === 'local', fetched = l?.model === 'ready';
  // Asked again whenever Settings opens: the host looks at the file.
  useEffect(() => void model().catch(() => {}), []);
  const toggle = (code: string) => {
    const next = languages.includes(code) ? languages.filter((x) => x !== code) : [...languages, code].slice(0, 4);
    void call('put', { c: 'prefs', id: 'speech_languages', patch: next }).catch(fail);
  };
  // This Mac is chosen by having its model; until then choosing it only shows what it needs.
  const choose = (where: 'local' | 'service') => {
    shown = where === 'local' ? 'local' : '';
    if (where === 'service' && !by) open({ kind: 'speech' });
    else if (where === 'local' && by && fetched) useLocal();
    else redraw();
  };
  // What changes for the person, in the state they are in: where their speech goes, or what it waits for.
  const svc = by ? serviceName(by.server) : '';
  const hint = !here ? `The speech service receives the recording when you stop dictation.`
    : fetched ? `What you say becomes text on ${HERE} and is sent nowhere.`
      : l?.model === 'failed' ? `The download did not finish: try again${by ? `; until then ${svc} goes on turning your speech into text` : ', or choose a speech service meanwhile'}.`
        : l?.supported ? `Its model is downloaded once from huggingface.co; ${by ? `until it is here, ${svc} goes on turning your speech into text` : `after that, what you say becomes text on ${HERE} and is sent nowhere`}.`
          : l ? 'The speech service receives the recording when you stop dictation.'
            : `Align52 is checking what ${HERE} needs to turn your speech into text.`;
  return (
    <>
      <Row name={WHERE} hint={hint}>
        <Choice name={WHERE} value={here ? 'local' : 'service'} all={[['local', 'On ' + HERE], ['service', 'At a speech service']]} set={choose} />
        <div class="speech-status">{here ? <OnThisMac l={l} used={!by} /> : <><span class="v">By {svc}, {by.model}</span><ActionKey type="button" class="btn" onClick={() => open({ kind: 'speech' })}>Change speech service</ActionKey></>}</div>
      </Row>
      {by && !here && <Row name={`Key for ${svc}`} hint={`Sent only to ${svc}, with each recording, and never shown again.`}><Key server={by.server} /></Row>}
      {children}
      <Row name={SPOKEN} hint={!languages.length ? 'Any language is listened for; choosing yours, up to four, helps Align52 write down the right words.'
        : `What you say is written in whichever of these you speak${languages.length >= 4 ? '; turn one off to choose another' : ', up to four'}.`}>
        <MenuChip name={SPOKEN} value="" label={LANGUAGES.filter(([k])=>languages.includes(k)).map(([,v])=>v).join(', ') || 'Any language'} checked={languages}
          options={LANGUAGES.map(([value,label])=>({value,label}))} choose={toggle} disabled={k=>!languages.includes(k) && languages.length>=4}/>
      </Row>
    </>
  );
}

/** Choosing a speech service: which, its address and model, its key, exactly what is sent and where, before anything
 *  is stored. Allow writes the preference, and the key if one was typed. */
export function SpeechSheet() {
  const by = pref('speech_by'), t = terms.speech;
  const [server, setServer] = useState<string>(by?.server ?? SERVICES[0].server);
  const [model, setModel] = useState<string>(by?.model ?? SERVICES[0].model);
  const [other, setOther] = useState(!!by && !SERVICES.some((s) => s.server === by.server));
  const [key, typeKey] = useState('');
  const [err, say] = useState('');
  useEffect(() => void loadTerms(), []);
  const at = server.trim().replace(/\/+$/, ''), asks = model.trim();
  const done = () => {
    open({ kind: 'settings', at: 'voice' });
    // “Frames”. Voice rebuilds its controls after the consent sheet closes.
    // Return to Change for a saved service or the visible service choice.
    page.focus = (scope) => {
      const row = [...scope.querySelectorAll('.set > .t')].find((t) => t.getAttribute('title') === WHERE)?.closest('.set');
      if (!row) return null;
      const sel = by ? '.btn' : '.surface-chip, .seg button:last-child';
      return [...row.querySelectorAll<HTMLElement>(sel)].find((n) => n.getClientRects().length && getComputedStyle(n).visibility === 'visible') ?? null;
    };
  };
  const same = !!by && by.server === at && by.model === asks && !key.trim();
  const allow = async () => {
    if (!at || !asks) return say('A speech service needs an address and a model.');
    try {
      await call('put', { c: 'prefs', id: 'speech_by', patch: { server: at, model: asks } });
      if (key.trim()) await setKey(at, key.trim());
      done();
    } catch (e) {
      say(said(e));
    }
  };
  const acts: Act[] = same
    ? [{ k: '⌘⌫', label: 'Turn off', do: () => void call('delete', { c: 'prefs', id: 'speech_by' }).then(done, fail) }, { k: 'esc', label: 'Close', do: done }]
    : [{ k: '↩', label: by ? 'Use this service' : 'Allow', kind: 'primary', do: () => void allow() }, { k: 'esc', label: by ? 'Close' : 'Not now', do: done }];
  const selectService = (value: string) => {
    const service = SERVICES.find(s => s.server === value);
    setOther(!service);
    if (service) { setServer(service.server); setModel(service.model); }
    else if (SERVICES.some(s => s.server === at)) { setServer(''); setModel(''); }
    say('');
  };
  const enter = (e: KeyboardEvent) => e.key === 'Enter' && !e.isComposing && (e.preventDefault(), void allow());
  return (
    <Frame size="md" title={by ? 'The speech service' : 'Use a speech service'} acts={acts}>
      <div class="terms">
        <p>The speech service receives the recording when you stop dictation and returns the text. Align52 keeps no recording.</p>
        <Row name="Service">
          <Choice name="Service" value={!other && SERVICES.some(s => s.server === at) ? at : ''}
            all={[...SERVICES.map(s => [s.server, s.name] as [string, string]), ['', 'Another server']]} set={selectService} />
        </Row>
        <Row name="Address">
          <input class="text wide" aria-label="Address" spellcheck={false} autocomplete="off" maxLength={200} placeholder="https://" value={server} readOnly={!other && SERVICES.some((s) => s.server === at)}
            onInput={(e) => (setServer(e.currentTarget.value), say(''))} onKeyDown={enter} />
          {/^http:/.test(at) && <p class="hint warn" role="alert">The connection to {at} would send the recording and any service key without encryption.</p>}
        </Row>
        <Row name="Model"><input class="text wide" aria-label="Model" spellcheck={false} autocomplete="off" maxLength={100} value={model} onInput={(e) => (setModel(e.currentTarget.value), say(''))} onKeyDown={enter} /></Row>
        <Row name="Key"><Key server={at} value={key} onInput={typeKey} /></Row>
        {err && <Failed class="v">{err}</Failed>}
        <h3>{at ? `Data sent to ${serviceName(at)}` : 'Data sent to the speech service'}</h3>
        <ul class="sends">{(t?.sent ?? []).map((s) => <li>{s}</li>)}</ul>
        {t && <p>Sent to <code>{at || 'the address above'}{t.path}</code>. One recording is at most {t.seconds % 60 ? `${t.seconds} s` : `${t.seconds / 60} min`}.</p>}
      </div>
    </Frame>
  );
}
