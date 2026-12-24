import type { ButtonHTMLAttributes, ComponentChildren, RefObject } from 'preact';
import { useLayoutEffect, useRef, useImperativeHandle } from 'preact/hooks';
import { fitKeyInk, type KeyFont } from './key-ink.ts';
import { createContext, toChildArray } from 'preact';
import '../../../core/src/page-key.css';

export const InKey = createContext(false);

export type KeyRank = 'primary' | 'ordinary' | 'quiet';
export type KeyTone = 'gone';

interface KeyProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  rank?: KeyRank;
  tone?: KeyTone;
  cap?: string;
  icon?: ComponentChildren;
  trailing?: ComponentChildren;
  square?: boolean;
  /** Fixed-width targets that centre the whole group with zero ink margins. */
  centered?: boolean;
  show?: 'hover' | 'pressed' | 'focus';
}

/** Compound controls that own their native button use the same face and
 * ink as Key. Their icons are explicit, so no child context is needed. */
export function keyFace(cls = '', rank:KeyRank = 'ordinary', shape?: 'square'|'centered') {
  return {type:'button' as const, class:cls ? 'kit-key ' + cls : 'kit-key', 'data-rank':rank,
    'data-square':shape === 'square' || undefined, 'data-optical':shape === 'centered' ? '' : undefined};
}

export function useKeyInk(button:RefObject<HTMLButtonElement | null>, fit = true, token?:KeyFont | ((key:HTMLButtonElement) => KeyFont | undefined)) {
  useLayoutEffect(() => { if (button.current && fit) fitKeyInk(button.current, true, typeof token === 'function' ? token(button.current) : token); });
}

/** Keep button semantics, events and refs on the native element in all three ranks. */
export function Key({ rank = 'ordinary', tone, cap, icon, trailing, square, centered, show, class: cls, children, ref, ...rest }: KeyProps) {
  const button = useRef<HTMLButtonElement>(null);
  useImperativeHandle(ref ?? null, () => button.current!, []);
  useKeyInk(button, !square && !centered);
  return <InKey.Provider value={true}><button ref={button} {...keyFace(String(cls || ''),rank,square ? 'square' : centered ? 'centered' : undefined)}
    {...rest} data-tone={tone} data-show={show}>
    {icon}{toChildArray(children).map(child => typeof child === 'string' || typeof child === 'number' ? <span>{child}</span> : child)}
    {cap && <kbd>{cap}</kbd>}{trailing}
  </button></InKey.Provider>;
}
