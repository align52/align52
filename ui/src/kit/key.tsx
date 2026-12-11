import type { ButtonHTMLAttributes, ComponentChildren } from 'preact';
import { useLayoutEffect, useRef, useImperativeHandle } from 'preact/hooks';
import { fitKeyInk } from './key-ink.ts';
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
  show?: 'hover' | 'pressed' | 'focus';
}

/** Keep button semantics, events and refs on the native element in all three ranks. */
export function Key({ rank = 'ordinary', tone, cap, icon, trailing, square, show, class: cls, children, ref, ...rest }: KeyProps) {
  const button = useRef<HTMLButtonElement>(null);
  useImperativeHandle(ref ?? null, () => button.current!, []);
  useLayoutEffect(() => { if (button.current) fitKeyInk(button.current); });
  return <InKey.Provider value={true}><button ref={button} type="button" {...rest} class={cls ? 'kit-key ' + cls : 'kit-key'} data-rank={rank}
    data-tone={tone} data-square={square || undefined} data-show={show}>
    {icon}{toChildArray(children).map(child => typeof child === 'string' || typeof child === 'number' ? <span>{child}</span> : child)}
    {cap && <kbd>{cap}</kbd>}{trailing}
  </button></InKey.Provider>;
}
