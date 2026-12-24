import { render } from 'preact';
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import { Glyph, I, Key } from '../ui.tsx';
import { sizeMenu } from '../picker.ts';
import type { Item } from './menu.ts';

type Group = {text:string; items:Item[]};
type MenuProps = {items:Item[]; kind?:string; pointer?:boolean; x:number; y:number; close:(restore:boolean)=>void};

function subgroups(items: Item[]): Group[] {
  return items.flatMap(item => item !== '-' && 'items' in item ? [item, ...subgroups(item.items)] : []);
}

function CommandMenu({items,x,y,close,kind,pointer}: MenuProps) {
  const panel = useRef<HTMLDivElement>(null);
  // Lay every group (including Back) in the same grid cell for one measurement.
  const [groups, setGroups] = useState(() => subgroups(items));
  const [path, navigate] = useState<Group[]>([]);
  const group = path.at(-1), back = () => navigate(path.slice(0,-1));
  useLayoutEffect(() => {
    const menu = panel.current!;
    menu.showPopover();
    const {width, height} = sizeMenu(menu);
    menu.style.left = Math.max(4,Math.min(x,innerWidth-width-4))+'px';
    menu.style.top = Math.max(4,Math.min(y,innerHeight-height-4))+'px';
    if (groups.length) setGroups([]);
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
    menu.scrollTop = 0;
    menu.querySelector<HTMLButtonElement>('[role=menuitem]:enabled')?.focus({preventScroll:true});
  },[group]);
  const keys = (e: KeyboardEvent) => {
    delete panel.current!.dataset.pointed;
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
  const rows = (page?: Group) => <div class="command-group">
    {page && <button type="button" role="menuitem" onClick={back}>Back</button>}
    {(page?.items ?? items).map((item,i)=>item==='-' ? <hr role="separator" key={i}/> :
      'items' in item ? <button type="button" key={i} role="menuitem" aria-haspopup="menu" onClick={()=>navigate([...path,item])}>
        <span>{item.text}</span><I n="chev"/></button> :
        <button type="button" key={i} role="menuitem" disabled={item.off} onClick={()=>{close(true);item.do();}}>
          <span>{item.mark === 'terminal' ? <I n="term"/> : item.mark && <Glyph agent={item.mark} size={16}/>}{item.text}</span>{item.key && <Key k={item.key}/>}</button>)}
  </div>;
  return <div ref={panel} popover="manual" data-picker role="menu" class="surface-menu command-menu"
    data-kind={kind} data-pointed={kind && pointer ? '' : undefined}
    aria-label={group?.text ?? 'Commands'} onKeyDown={keys}>
    {rows(group)}
    {groups.map(rows)}
  </div>;
}

let dismiss: (()=>void) | undefined;

export function openCommandMenu(items: Item[], x:number, y:number, kind?:string, pointer?:boolean) {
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
  render(<CommandMenu items={items} kind={kind} pointer={pointer} x={x} y={y} close={close}/>,container);
}
