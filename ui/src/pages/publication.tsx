import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { BoardPage, PublicationAction } from '../../../core/proto/protocol.ts';
import { LOCAL_TARGET } from '../client.ts';
import { nextFrame } from '../frame.ts';
import { Key } from '../kit/index.ts';
import { records, fail } from '../page.ts';
import { projectOwner } from '../workspace/project-members.ts';
import { pageClient, pageLive } from '../workspace/target-pages.ts';
import { I } from '../ui.tsx';
import { pageAddress, publicationControls } from './board/model.ts';
import { fitSketchPaper, paint, shell } from './display.ts';
import { firstFrame } from './first-frame.ts';
import { pageDocument } from './document.ts';
import { uploadPageBytes } from './person/store.ts';

// Paint from the same manifest as the still, never from the annotated frame.
// The isolated document keeps its own restrictive policy when opened as a file.
async function standalone(title: string, markup: string) {
  const doc = pageDocument(shell);
  doc.title = title;
  paint(doc, markup, true);
  fitSketchPaper(doc);
  for (const style of doc.querySelectorAll('style')) {
    // The kit header contains instructions for linking it from a personal page.
    if (style.textContent?.startsWith('/* Align52 page kit:')) {
      style.textContent = style.textContent.slice(style.textContent.indexOf('*/') + 2);
    }
  }
  for (const image of doc.querySelectorAll<HTMLImageElement>('img[src]')) {
    const frozen = await firstFrame(image.getAttribute('src')!);
    if (frozen) image.src = frozen;
  }
  const pause = doc.createElement('style');
  pause.textContent = '*,*::before,*::after{animation-play-state:paused!important;transition:none!important}';
  doc.body.append(pause);
  return new TextEncoder().encode(doc.documentElement.outerHTML);
}

// Keep whole path components in the row. The full selectable path stays
// available to keyboard and pointer users when only the tail fits.
function RepositoryPath({value}: {value:string}) {
  const ref = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const code = ref.current!;
    const fit = () => {
      delete code.dataset.short;
      code.removeAttribute('tabindex');
      if (code.scrollWidth <= code.clientWidth) return;
      const parts = value.split('/');
      if (!parts.at(-1)) parts.pop();
      const suffix = value.endsWith('/') ? '/' : '';
      do {
        parts.shift();
        code.dataset.short = parts.length ? '…/' + parts.join('/') + suffix : 'Full path';
      } while (parts.length && code.scrollWidth > code.clientWidth);
      code.tabIndex = 0;
    };
    fit();
    const update = nextFrame(fit);
    const observer = new ResizeObserver(update);
    observer.observe(code);
    return () => { observer.disconnect(); update.cancel(); };
  }, [value]);
  return <code ref={ref} aria-label={value}><span>{value}</span></code>;
}

const publishIcon = <svg class="i" aria-hidden="true" viewBox="0 0 16 16">
  <path d="M8 10V2M4.5 5.5 8 2l3.5 3.5M2.5 9v4.5h11V9"/>
</svg>;

export function usePublication(project: string, page: BoardPage | undefined, markup: string | undefined) {
  const [busy, setBusy] = useState(false);
  if (!page || markup === undefined || page.state === 'idea_bin') return {};
  const copy = page.publication;
  if (copy?.foreign) return {
    reader: true,
    rows: <div class="publication-row" aria-label="Published page">
      <span>{copy.publisher}</span><RepositoryPath value={copy.path}/>
    </div>,
  };
  const owner = projectOwner(project);
  const peer = pageClient(owner.target);
  const here = () => {
    const current = projectOwner(project);
    return current.target === LOCAL_TARGET && current.project_id === owner.project_id &&
      pageLive(LOCAL_TARGET) && pageClient(LOCAL_TARGET) === peer &&
      !!records.getRecord('projects', LOCAL_TARGET, owner.project_id)?.open;
  };
  const {folder, withdraw: canWithdraw} = publicationControls(page, {
    local: owner.target === LOCAL_TARGET, connected: here(),
    device: !!peer?.offers('device.publication'), upload: !!peer?.offers('pages.upload'),
  });
  if (!folder && !copy) return {};
  const {version, title} = page;
  const name = pageAddress(page);
  const apply = async (action: PublicationAction) => {
    if (busy || !peer || !here()) return;
    setBusy(true);
    try {
      if (action.kind === 'publish') {
        const bytes = await standalone(title, markup);
        if (!here()) return;
        await uploadPageBytes({upload: args => peer.call('pages.upload', args)}, action.upload, bytes, owner.project_id);
        if (!here()) return;
      }
      await peer.call('device.publication', {project_id: owner.project_id, action});
    } catch (e) {
      fail(e instanceof Error ? e.message : String(e), project);
    } finally { setBusy(false); }
  };
  const publish = folder && <Key rank="primary" icon={publishIcon} disabled={busy}
    title={folder + page.name + '.html'}
    onClick={() => void apply({kind:'publish', name, version, folder, upload:crypto.randomUUID(), previous:copy?.digest ?? null})}>
    {copy ? 'Publish again' : folder.length <= 24 ? 'Publish to ' + folder : 'Publish page'}
  </Key>;
  const withdraw = copy && canWithdraw && <Key rank="quiet" disabled={busy}
    title={'Remove ' + copy.path + ' and keep ' + title + ' on My pages'}
    onClick={() => void apply({kind:'withdraw', name, version, previous:copy.digest})}>Withdraw</Key>;
  if (!copy) return {
    action:publish,
    rows:folder && folder.length > 24 && <div class="publication-row"><span>Publish to</span><RepositoryPath value={folder}/></div>,
  };
  if (copy.version !== version) return {
    rows:<div class="publication-history">
      <span class="publication-stamp"><svg class="i" viewBox="0 0 16 16" aria-hidden="true"><path d="M2 14h3L14 5l-3-3-9 9zM9 4l3 3"/></svg>Changed since published</span>
      <div>{withdraw}{publish}</div>
    </div>,
  };
  return {
    action:withdraw,
    rows:<div class="publication-receipt" role="status">
      <div class="publication-row"><span class="publication-stamp"><I n="check"/>Published</span><RepositoryPath value={copy.path}/></div>
      <div class="publication-row"><span>Git</span><span>{copy.committed ? 'Committed' : 'Uncommitted'}</span>
        {!copy.committed && <span>You or an agent can commit this file.</span>}</div>
    </div>,
  };
}
