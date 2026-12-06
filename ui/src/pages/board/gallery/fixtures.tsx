import { render } from 'preact';
import type { BoardPage, FetchPage, ListPages } from '../../../../../core/proto/protocol.ts';
import { VERSION } from '../../../../../core/proto/protocol.ts';
import type { Client } from '../../../client.ts';
import { Built, Button, Screen, States, Ways } from '../../../kit/gallery/samples.tsx';
import tokens from '../../../tokens.css?raw';
import draw from '../../../draw/draw.css?raw';
import gallery from '../../../kit/gallery/gallery.css?raw';
import { pageAddress } from '../model.ts';

const examples = [
  ['interface','poolside','Poolside screen',Screen,'agy',''],
  ['interface','start','Start a set',Button,'codex','interface/poolside'],
  ['interface','training-states','States of a set',States,'claude',''],
  ['interface','set-options','Choose a set',Ways,'pi','interface/training-states'],
  ['storage','architecture','How Tidepool is built',Built,'claude','interface/poolside'],
  ['storage','synchronise','Keep two devices in sync',States,'codex','storage/architecture'],
  ['storage','offline','Offline storage options',Ways,'agy','interface/set-options'],
  ['storage','restore','Restore the last set',Button,'opencode','storage/offline'],
  ['training','preview','Preview a workout',Screen,'opencode','interface/poolside'],
  ['training','intervals','Interval transitions',States,'pi','training/preview'],
  ['training','set-builder','The workout builder',Built,'claude','storage/architecture'],
  ['training','start-lap','Start the next lap',Button,'codex','training/set-builder'],
] as const;

export function galleryWire(client: Client, variant: string | null) {
  let version = 1;
  let saved: {state:string; text:string} | null = null;
  document.addEventListener('gallery-saved-output', () => { saved = {state:'finished',text:'46.9 seconds'}; });
  let waiting: number | undefined;
  const content = new Map<string, Uint8Array>();
  let pages: BoardPage[] = examples.map(([area,name,title,Drawing,agent,on], i) => {
    const node = document.createElement('div');
    render(<Drawing/>, node);
    const picture = node.querySelector('svg')!;
    const part = picture.querySelector('g') ?? picture;
    part.setAttribute('data-piece','drawing');
    const file = name + '.html';
    const bytes = new TextEncoder().encode('<style>' + tokens + draw + gallery +
      'body{margin:0;background:var(--bg)}svg{display:block;width:100%}</style>' + node.innerHTML);
    render(null,node);
    const address = area + '/' + name;
    content.set(address, bytes);
    return {area,name,title,form:'html', files:[{name:file,digest:String(i).padStart(64,'0')}],
      maker:{agent,session:null}, time:Date.UTC(2026,11,1+i%4), version:'shown-'+i,
      state:i%4===3 ? 'draft' : 'truth', pieces:[{name:'diagram-option',state:'truth',source:{
        file:{name:file,digest:String(i).padStart(64,'0')},selector:'drawing',form:'html'}},
        ...(i===1 ? [{name:'paper',state:'idea_bin' as const}] : [])],
      threads:on ? [on] : [],anchors:[],described_files_changed:i===2};
  });
  // The actual joined dispatcher and run controls can also be inspected on their own.
  const forms = {
    code:{form:'openapi',file:'pool.openapi.json',text:JSON.stringify({openapi:'3.1.0',info:{title:'Pool API',version:'1'},
      paths:{'/laps':{get:{summary:'List laps',responses:{'200':{description:'Lap times'}}}}}}),selector:'get /laps',piece:'get-laps'},
    cell:{form:'cell',file:'splits.py',text:'print(min([48.2, 46.9]))',selector:null,piece:null},
    markdown:{form:'markdown',file:'notes.md',text:'# Poolside notes\nWatch the clock.\n\nRecovery\n--------\nRest between sets.\n',
      selector:'recovery',piece:'recovery-option'},
  };
  if (variant && Object.hasOwn(forms,variant)) {
    const sample = forms[variant as keyof typeof forms];
    const file = {name: sample.file,digest:'1'.repeat(64)};
    pages = [{...pages[0]!, form:sample.form, files:[file], pieces:sample.piece ? [{
      name:sample.piece,state:'truth',source:{file,form:sample.form,selector:sample.selector},
    }] : []}];
    content.set(pageAddress(pages[0]!), new TextEncoder().encode(sample.text));
  }
  if (variant === 'empty') pages = [];
  if (variant === 'one') pages = [{...pages[0]!, area:null}];
  if (variant === 'long') pages = [{...pages[0]!,title:'How a swimmer resumes an interrupted training set after the phone and watch have both recorded changes'}];
  const reply = (id:number, ok:unknown) => client.bridge.onframe(JSON.stringify({t:'reply',id,ok}));
  const index = () => ({version:String(version),areas:[...new Set(pages.map(p => p.area).filter(Boolean))],pages});
  client.bridge.send = frame => {
    const {id,name,args} = JSON.parse(String(frame));
    if (name === 'pages.list') {
      if (waiting !== undefined) client.bridge.onframe(JSON.stringify({t:'reply',id:waiting,err:{code:'gone',message:'Replaced'}}));
      waiting = undefined;
      if (variant === 'error') client.bridge.onframe(JSON.stringify({t:'reply',id,err:{code:'failed',message:'Could not read the page index.'}}));
      else if ((args as ListPages).since === String(version)) waiting = id;
      else reply(id,index());
    } else if (name === 'pages.content') {
      const request: FetchPage = args;
      const p = pages.find(p => pageAddress(p) === request.name || p.pieces.some(s => pageAddress(p)+'/'+s.name === request.name))!;
      const bytes = content.get(pageAddress(p)) ?? content.get('interface/poolside')!;
      reply(id,{name:request.name, title:p.title, state:p.state, form:p.form,file:p.files[0]!.name,version:p.version,
        pieces:p.pieces.map(s => s.name),bytes:Array.from(bytes)});
    } else if (name === 'pages.cell' && args.action.kind === 'read') reply(id,saved);
    else throw Error('Unexpected gallery call ' + name);
  };
  document.addEventListener('gallery-retire', () => {
    const p = pages[0]!;
    pages = [{...p, state:'idea_bin',version:'retired'},...pages.slice(1)];
    version++;
    if (waiting !== undefined) { const id = waiting; waiting = undefined; reply(id,index()); }
  }, {once:true});
  client.bridge.onframe(JSON.stringify({t:'welcome',v:VERSION,calls:['pages.list','pages.content','pages.cell']}));
}
