import { chmod, lstat, readdir, realpath, rm } from "node:fs/promises";
import path from "node:path";

/** Bytes of the regular files under `p` (a file counts itself). Symlinks are never followed; a missing path is 0. */
export async function treeBytes(p: string): Promise<number> {
  const st = await lstat(p).catch(() => null);
  if (!st) return 0;
  if (st.isFile()) return st.size;
  if (!st.isDirectory()) return 0;
  let total = 0;
  for (const name of await readdir(p).catch(() => [] as string[])) total += await treeBytes(path.join(p, name));
  return total;
}

/** Give the owner rights back on every directory below `dir` (extracted modes may be 000), without following links. */
async function grantOwner(dir: string): Promise<void> {
  const st = await lstat(dir).catch(() => null);
  if (!st?.isDirectory()) return;
  await chmod(dir, 0o700).catch(() => undefined);
  for (const name of await readdir(dir).catch(() => [] as string[])) await grantOwner(path.join(dir, name));
}

/**
 * Delete `target` (file or directory tree) and return the bytes freed. Refuses unless `target` lies strictly inside
 * `root` both lexically and after resolving its parent's real path, and refuses a target that is itself a symlink —
 * so a link planted inside DATA_DIR can never redirect a purge elsewhere. Links inside the tree are removed, not
 * followed (`rm` unlinks them).
 */
export async function removeUnder(root: string, target: string): Promise<number> {
  const absRoot = path.resolve(root);
  const absTarget = path.resolve(target);
  const rel = path.relative(absRoot, absTarget);
  if (rel === "" || rel.startsWith("..") || path.isAbsolute(rel)) throw new Error(`refusing to delete outside ${absRoot}: ${absTarget}`);
  const st = await lstat(absTarget).catch(() => null);
  if (!st) return 0;
  if (st.isSymbolicLink()) throw new Error(`refusing to delete through a symlink: ${absTarget}`);
  const realRoot = await realpath(absRoot);
  const realParent = await realpath(path.dirname(absTarget));
  const relParent = path.relative(realRoot, realParent);
  if (relParent.startsWith("..") || path.isAbsolute(relParent)) throw new Error(`refusing to delete outside ${absRoot}: ${absTarget}`);
  const bytes = await treeBytes(absTarget);
  await grantOwner(absTarget);
  await rm(absTarget, { recursive: true, force: true });
  return bytes;
}
