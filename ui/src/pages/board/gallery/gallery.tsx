import '../../../tokens.css';
import '../../../parts.css';
import '../../../draw/draw.css';
import '../../../craft/craft.css';
import '../../../workspace/board.css';
import { mockIPC, mockWindows } from '@tauri-apps/api/mocks';
import { render } from 'preact';
import { makerLabel } from '../model.ts';
import { galleryWire } from './fixtures.tsx';

async function mount() {
  mockWindows('board-gallery');
  mockIPC(() => null);
  const {client,records} = await import('../../../page.ts');
  for (const id of ['agy','claude','codex','opencode','pi']) records.agents.set(id,{
    id, name:makerLabel(id), supported:true, rev:1, checked:0, own:false, note:null, checks:false,
    options:[], installed:false, command_fails:null, version:null, signed_in:null, identity:null,
    stale:false, limited:null, events:false, resume:false, permissions:null, questions:null,
  });
  galleryWire(client, new URLSearchParams(location.search).get('case'));
  const {PageBoard} = await import('../index.ts');
  render(<PageBoard project="board-gallery" projectName="Tidepool"/>, document.body);
}
void mount();
