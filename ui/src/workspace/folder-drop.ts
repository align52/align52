// A file list or a URL alone says nothing about whether a folder is present.
// Protected drag stores can withhold the entry until drop.
export function directory(data: DataTransfer) {
  const files = Array.from(data.items).filter(item => item.kind === 'file');
  if (files.length !== 1) return;
  const item = files[0]!;
  const entry = item.webkitGetAsEntry?.();
  if (entry ? !entry.isDirectory : !['inode/directory', 'public.folder'].includes(item.type)) return;
  return { name: entry?.name ?? item.getAsFile()?.name, item };
}

// FileSystemEntry.fullPath is relative to the drag's virtual filesystem.
// Only a native absolute path can be handed to project.add.
export function directoryPath(file: (File & { path?: string }) | null, name: string | undefined) {
  const path = file?.path;
  if (!path || !name || !/^(?:\/|[a-z]:[\\/])/i.test(path)) return;
  if (path.split(/[\\/]/).at(-1) === name) return path;
}
