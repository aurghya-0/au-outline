import { diffText } from "./diff";

/**
 * Merge a local focused-editor buffer (base -> local) with a remote store
 * change (base -> remote) so a debounced/stale buffer never overwrites remote
 * edits. Pure non-overlapping edits are transformed; overlapping replacements
 * preserve both inserted texts instead of dropping either side.
 */
export function mergeRemoteText(base: string, local: string, remote: string): string {
  if (local === base) return remote;
  if (remote === base) return local;
  if (local === remote) return local;
  const localEdit = diffText(base, local);
  const remoteEdit = diffText(base, remote);
  if (!localEdit) return remote;
  if (!remoteEdit) return local;

  const lStart = localEdit.index;
  const lEnd = lStart + localEdit.deleteCount;
  const rStart = remoteEdit.index;
  const rEnd = rStart + remoteEdit.deleteCount;

  if (rEnd <= lStart) {
    return (
      local.slice(0, rStart) +
      remoteEdit.insert +
      local.slice(rStart + remoteEdit.deleteCount)
    );
  }
  const shift = localEdit.insert.length - localEdit.deleteCount;
  if (rStart >= lEnd) {
    const at = rStart + shift;
    return local.slice(0, at) + remoteEdit.insert + local.slice(at + remoteEdit.deleteCount);
  }
  // Overlapping replacements: keep both inserted texts and the untouched base ends.
  const start = Math.min(lStart, rStart);
  const end = Math.max(lEnd, rEnd);
  return base.slice(0, start) + remoteEdit.insert + localEdit.insert + base.slice(end);
}
