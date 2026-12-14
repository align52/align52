// A person's own container added as an environment (design/agent-setup/NOTES.md, "Where a design like this breaks",
// point 4, and item 7 of its list): Align52's core keeps its data, and the agents keep their sign-ins, in the
// container's home folder, which is no volume. Building the container again starts from its image, and both are gone.
// The adding flow says so beside the containers it offers, before one is added.
import type { Hop } from '../client.ts';

/** What the list of containers to add says under itself. */
export const CONTAINER_KEEPS =
  'Align52’s data and the agents’ sign-ins are kept inside the container: building it again removes them.';

/** Whether a found environment is a container, which the line above is about. A sandbox is never offered here. */
export function keepsInside(item: { hops: readonly Hop[] }): boolean {
  const last = item.hops[item.hops.length - 1];
  return last?.kind === 'docker' || last?.kind === 'kube';
}
