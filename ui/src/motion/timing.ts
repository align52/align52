// “Twelve rules of craft”, rule 10. CSS and Web Animations read the same clock.
import type { MotionAmbient } from '../../../core/proto/protocol.ts';

export function token(name: string) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}
export function duration(name: string) {
  const value = token(name);
  return parseFloat(value) * (value.endsWith('ms') ? 1 : 1000);
}
export function timing(time: string, curve = '--ease') {
  return { duration: duration(time), easing: token(curve) };
}

/** The level of the effects: the person's choice (the core's `motion_ambient`: off, still, breathing), with Full held
 *  at Still while the system asks for less: Reduce Motion, or Low Power Mode (which the host tells the page). The
 *  board and the session marks follow this setting. */
export type Effects = 'off' | 'still' | 'full';
export const power = { low: false };
const reduce = matchMedia('(prefers-reduced-motion: reduce)');
export function effectsOf(chosen: MotionAmbient): Effects {
  return chosen === 'off' ? 'off' : chosen === 'still' || reduce.matches || power.low ? 'still' : 'full';
}

export function motionAllowed() {
  return (
    !matchMedia('(prefers-reduced-motion: reduce)').matches &&
    !['still', 'off'].includes(document.documentElement.dataset.effects ?? 'full')
  );
}
