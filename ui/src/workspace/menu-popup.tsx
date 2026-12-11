import { render } from 'preact';
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import { I, Key } from '../ui.tsx';
import type { Item } from './menu.ts';

type Group = {text:string; items:Item[]};
type MenuProps = {items:Item[]; x:number; y:number; close:(restore:boolean)=>void};

function CommandMenu({items,x,y,close}: MenuProps) {
  const panel = useRef<HTMLDivElement>(null);
  const [path, navigate] = useState<Group[]>([]);
  const group = path.at(-1), back = () => navigate(path.slice(0,-1));
  useLayoutEffect(() => {
    const menu = panel.current!;
    menu.showPopover();
    const outside = (e: PointerEvent) => { if (!menu.contains(e.target as Node)) close(false); };
    const dismiss = () => close(true);
    document.addEventListener('pointerdown',outside,true);
    window.addEventListener('resize',dismiss);
    window.addEventListener('blur',dismiss);
    return () => {
      document.removeEventListener('pointerdown',outside,true);
      window.removeEventListener('resize',dismiss);
      window.removeEventListener('blur',dismiss);
    };
  },[]);
  useLayoutEffect(() => {
    const menu = panel.current!;
    menu.style.left = Math.max(4,Math.min(x,innerWidth-menu.offsetWidth-4))+'px';
    menu.style.top = Math.max(4,Math.min(y,innerHeight-menu.offsetHeight-4))+'px';
    menu.querySelector<HTMLButtonElement>('[role=menuitem]:enabled')?.focus({preventScroll:true});
  },[group,x,y]);
  const keys = (e: KeyboardEvent) => {
    const rows = [...panel.current!.querySelectorAll<HTMLButtonElement>('[role=menuitem]:enabled')];
    const index = rows.indexOf(document.activeElement as HTMLButtonElement);
    const target = e.key==='Home' ? 0 : e.key==='End' ? rows.length-1 :
      e.key==='ArrowDown' ? (index+1)%rows.length : e.key==='ArrowUp' ? (index+rows.length-1)%rows.length : -1;
    if (target>=0) rows[target]?.focus();
    else if (e.key==='ArrowRight' && rows[index]?.hasAttribute('aria-haspopup')) rows[index]!.click();
    else if (e.key==='ArrowLeft' && group) back();
    else if (e.key==='Escape' || e.key==='Tab') close(true);
    else if (e.key.length===1 && !e.ctrlKey && !e.metaKey && e.key!==' ') {
      const after = [...rows.slice(index+1),...rows.slice(0,index+1)];
      after.find(row=>row.textContent?.trim().toLowerCase().startsWith(e.key.toLowerCase()))?.focus();
    } else return;
    e.preventDefault();
    e.stopPropagation();
  };
  return <div ref={panel} popover="manual" data-picker role="menu" class="surface-menu command-menu"
    aria-label={group?.text ?? 'Commands'} onKeyDown={keys}>
    {group && <button type="button" role="menuitem" onClick={back}>Back</button>}
    {(group?.items ?? items).map((item,i)=>item==='-' ? <hr role="separator" key={i}/> :
      'items' in item ? <button type="button" key={i} role="menuitem" aria-haspopup="menu" onClick={()=>navigate([...path,item])}>
        <span>{item.text}</span><I n="chev"/></button> :
        <button type="button" key={i} role="menuitem" disabled={item.off} onClick={()=>{close(true);item.do();}}>
          <span>{item.text}</span>{item.key && <Key k={item.key}/>}</button>)}
  </div>;
}

let dismiss: (()=>void) | undefined;

export function openCommandMenu(items: Item[], x:number, y:number) {
  dismiss?.();
  const previous = document.activeElement;
  const container = document.createElement('div');
  (document.querySelector('dialog[open]') ?? document.body).append(container);
  document.documentElement.classList.add('system-menu-open');
  const close = (restore:boolean) => {
    if (!container.isConnected) return;
    render(null,container);
    container.remove();
    document.documentElement.classList.remove('system-menu-open');
    dismiss = undefined;
    if (restore && previous instanceof HTMLElement && previous.isConnected) previous.focus({preventScroll:true});
  };
  dismiss = () => close(true);
  render(<CommandMenu items={items} x={x} y={y} close={close}/>,container);
}
