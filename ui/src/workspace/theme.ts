import { PREF_DEFAULTS, type WindowTheme } from '../../../core/proto/protocol.ts';
import { LOCAL_TARGET } from '../client.ts';
import { records } from '../page.ts';

export const themes: readonly WindowTheme[] = ['graphite', 'black', 'slate', 'umber'];
export const ansi = ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white',
  'bright-black', 'bright-red', 'bright-green', 'bright-yellow', 'bright-blue', 'bright-magenta', 'bright-cyan', 'bright-white'] as const;

// All windows, including windows attached to a runner, use the laptop preference.
// The native host supplies the saved theme while the local snapshot is in flight.
export function windowTheme(): WindowTheme {
  const local = records.forTarget(LOCAL_TARGET);
  const preference = local.prefs.get('theme');
  if (preference?.id === 'theme') return preference.value;
  const initial = new URLSearchParams(location.search).get('theme');
  return !local.glance && themes.includes(initial as WindowTheme) ? initial as WindowTheme : PREF_DEFAULTS.theme;
}
