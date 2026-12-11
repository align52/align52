// Settings › Projects: flat hairline rows for Sandbox image and Sandbox network (Package R6).
import { useEffect, useState } from 'preact/hooks';
import type { Project, ProjectPatch, SandboxNetwork } from '../../../core/proto/protocol.ts';
import { pageClient } from './target-pages.ts';
import { fail } from '../page.ts';
import { Refused } from '../signs/index.tsx';
import { Choice, Row } from './form.tsx';
import { sandboxNetworkHint, validateSandboxImage } from './sandbox.ts';

const NETWORKS: [SandboxNetwork, string][] = [
  ['none', 'None'],
  ['providers', 'Model providers'],
  ['full', 'Full'],
];

export function SandboxProjectSettings({ project, target, live }: { project: Project; target: string; live: boolean }) {
  const [draft, setDraft] = useState(project.sandbox_image ?? '');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setDraft(project.sandbox_image ?? '');
    setError('');
  }, [project.id, project.sandbox_image]);

  const patch = async (p: Partial<ProjectPatch>) => {
    setSaving(true);
    try {
      const peer = pageClient(target);
      if (!live || !peer) throw new Error('The project environment is offline.');
      await peer.call('put', { c: 'projects', id: project.id, patch: p });
      setError('');
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if ('sandbox_image' in p) setError(msg);
      else fail(e);
    } finally {
      setSaving(false);
    }
  };

  const commitImage = () => {
    const checked = validateSandboxImage(draft);
    if ('error' in checked) {
      setError(checked.error);
      return;
    }
    setError('');
    if (checked.image === (project.sandbox_image ?? '')) {
      setDraft(checked.image);
      return;
    }
    setDraft(checked.image);
    void patch({ sandbox_image: checked.image });
  };

  const network: SandboxNetwork = project.sandbox_network ?? 'providers';

  return (
    <>
      <Row
        name="Sandbox image"
        hint="Container image used when you start a sandbox session for this project."
      >
        <input
          class="text sb-image-input"
          type="text"
          aria-label={`${project.name} sandbox image`}
          placeholder="Not set"
          spellcheck={false}
          autocomplete="off"
          maxLength={256}
          disabled={saving || !live}
          value={draft}
          data-refused={!!error || undefined}
          onInput={(e) => {
            setDraft(e.currentTarget.value);
            if (error) setError('');
          }}
          onBlur={commitImage}
          onKeyDown={(e) => {
            if (e.isComposing) return;
            if (e.key === 'Enter') {
              e.preventDefault();
              commitImage();
            }
          }}
        />
        {error && <Refused class="sb-image-err">{error}</Refused>}
      </Row>
      <Row name="Sandbox network" hint={sandboxNetworkHint(network)}>
        {!live ? <span class="v">{NETWORKS.find(([id]) => id === network)?.[1]}</span> : <Choice
          name={`${project.name} sandbox network`}
          value={network}
          all={NETWORKS}
          set={(sandbox_network) => void patch({ sandbox_network })}
        />}
      </Row>
    </>
  );
}
