/** The same destinations while the sandbox runs and while its changes await review. */
export function RefusedHosts({ hosts }: { hosts?: readonly string[] }) {
  if (!hosts?.length) return null;
  return (
    <dl class="sb-refused">
      <dt>Refused hosts</dt>
      {hosts.map(host => <dd key={host}>{host}</dd>)}
    </dl>
  );
}
