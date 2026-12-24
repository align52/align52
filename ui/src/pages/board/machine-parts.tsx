import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import { I } from '../../ui.tsx';
import { nextFrame } from '../../frame.ts';
import { Field, Mark } from '../../kit/index.ts';
import { measureLineWidth, type FieldProps } from '../../kit/field.tsx';
import { middle } from '../../way.ts';
import { EnvironmentMark } from '../../workspace/environment-mark.tsx';
import type { Place } from '../../workspace/places.ts';
import { compactPath, folderName } from './machine-map.ts';

export const reason = (error: unknown) => error instanceof Error ? error.message : String(error);

export function Fit({ text, path, title = text, cardRoom }: { text: string; path?: boolean | 'folder'; title?: string; cardRoom?: number }) {
  const node = useRef<HTMLSpanElement>(null);
  const [ink, show] = useState(text);
  useLayoutEffect(() => {
    const box = node.current!;
    const fit = () => {
      const style = getComputedStyle(box);
      const room = parseFloat(style.width);
      if (!room) return;
      const font = [style.fontStyle,style.fontWeight,style.fontSize,style.fontFamily].join(' ');
      const fits = (s: string) => measureLineWidth(s, font) <= room;
      if (fits(text)) return show(text);
      let low = 4, high = text.length;
      const shorten = (n:number) => path ? compactPath(text,n,path === 'folder') : middle(text,n);
      while (low + 1 < high) {
        const n = Math.floor((high + low)/2);
        if (fits(shorten(n))) low = n;
        else high = n;
      }
      show(low > 4 ? shorten(low) : '…');
    };
    const update = nextFrame(fit);
    const watch = new ResizeObserver(update);
    watch.observe(box);
    // When the map changes columns, measure the new grid before paint.
    // The observer alone would keep the previous path for another frame.
    fit();
    return () => { watch.disconnect(); update.cancel(); };
  }, [text,path,cardRoom]);
  return <span class="pm-fit" data-text={text} data-short={ink !== text || undefined} ref={node} aria-label={title} title={title}><span>{ink}</span></span>;
}

// Leave the full value in the native input for editing, selection and copy.
export function MachineField({ path, ...props }: FieldProps & { path?:boolean }) {
  const text = props.value || props.placeholder;
  return <div class="pm-field" data-face={props.face} title={text}>
    <Field {...props}/>
    {text && <span class="pm-rest" aria-hidden="true"><Fit text={text} path={path}/></span>}
  </div>;
}

export function SandboxMark() {
  return <EnvironmentMark env={{hops:[{kind:'docker',runtime:'docker',container:''}]}}/>;
}

export function Folder({ place, home, cardRoom }: { place: Place; home?: string; cardRoom?: number }) {
  return <span class="pm-path">{place.sandbox ? <><SandboxMark/>Sandbox</> :
    <><I n="folder"/><Fit text={folderName(place.checkout,home)} title={place.checkout} cardRoom={cardRoom} path="folder"/></>}</span>;
}

export function Sessions({ place, size = 16 }: { place: Place; size?: number }) {
  const width = Math.min(size, (size === 16 ? 48 : 84) / place.sessions.length);
  return <span class="pm-sessions" style={{gap:place.sessions.length > 2 ? 0 : undefined}}>
    {place.sessions.map(run => <span key={run.key} title={run.name} role="img" aria-label={run.name}
      style={{width,height:width}}>{run.agent ? <Mark maker={run.agent} size={width}/> : <I n="term"/>}</span>)}
  </span>;
}
