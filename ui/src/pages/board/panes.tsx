import type { ComponentChildren } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import type { BoardPage } from '../../../../core/proto/protocol.ts';
import { Key, ListRow, Mark, PlainName, RowList, StateSign } from '../../kit/index.ts';
import { OpenedPage } from '../pane.tsx';
import { isRunForm } from '../forms/run/still.ts';
import { formatPageDate, type BinnedItem } from './model.ts';
import { Thumbnail } from './thumbnail.tsx';
import type { BoardStills } from './wire.ts';

export function IdeaBinPane({items, close, open, change, stills}: {
  change?: (item:BinnedItem, kind:'restore_page'|'restore_piece'|'delete_forever') => Promise<void>;
  items:BinnedItem[]; close:()=>void; open:(name:string)=>void; stills:BoardStills;
}) {
  const [picked, select] = useState(''), [confirm, ask] = useState('');
  return <aside class="pb-side" aria-label="Idea bin">
    <header class="kit-pane-head"><span class="kit-maker-tile"><StateSign state="bin"/></span>
      <div><strong>Idea bin</strong><small>{items.length} {items.every(i=>i.kind==='piece') ? (items.length===1?'piece':'pieces') : 'items'}</small></div>
      <Key rank="quiet" cap="esc" aria-label="Close idea bin" onClick={close}>Close idea bin</Key></header>
    <div class="pb-scroll"><RowList label="Idea bin entries">{items.map(item => {
      const active = picked === item.address;
      return <ListRow key={item.address} label={item.address} className="pb-bin-entry" selected={active}>
        <div class="kit-bin-line"><button class="kit-bin-pick" aria-pressed={active} onClick={()=>{select(item.address);ask('');}}>
          <span class="kit-miniature"><Thumbnail page={item.page} stills={stills}/></span>
          <Mark maker={item.maker} size={12}/><span><strong>{item.piece ?? item.title}</strong><PlainName name={item.address}/></span>
        </button>
        {active ? <div class="kit-bin-actions">{confirm === item.version ? <>
          <span>{item.title} ({item.address}) cannot be brought back.</span><Key onClick={()=>{ask('');void change?.(item,'delete_forever');}}>Delete for good</Key>
          <Key rank="quiet" onClick={()=>ask('')}>Cancel</Key></> : <>
          <Key rank="quiet" onClick={()=>open(item.address)}>{'Open '+item.kind}</Key>
          {change && <Key onClick={()=>void change(item,item.kind==='piece'?'restore_piece':'restore_page')}>Bring back to board</Key>}
          {change && item.kind==='page' && <Key rank="quiet" onClick={()=>ask(item.version)}>Delete for good</Key>}</>}</div> :
          <time>{formatPageDate(item.time).label}</time>}</div>
      </ListRow>;
    })}</RowList></div></aside>;
}

export function BoardPagePane({project, projectName, page, name, selected, onPoint, stills, close, pieceActions}: {
  pieceActions?:ComponentChildren; project: string; projectName: string; page: BoardPage; name: string; selected: string;
  onPoint: (address: string) => void; stills: BoardStills; close: () => void;
}) {
  useEffect(() => () => {
    if (isRunForm(page.form,page.files[0]?.name ?? '')) stills.refresh(page);
  }, [stills,page.version]);
  return <aside class="pb-side" aria-label="Opened page">
    <div class="pb-document page-pane">
      <OpenedPage close={close} project={project} projectName={projectName} name={name} page={page} selected={selected} onPoint={onPoint}/>
    </div>
    {pieceActions}
  </aside>;
}
