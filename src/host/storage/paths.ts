import { lstatSync, mkdirSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, posix, relative, resolve, sep, win32 } from 'node:path'

export interface StoragePaths {
  root: string
  database: string
  media: string
  images: string
  uploads: string
  articles: string
  exports: string
  backups: string
}

export function resolveStoragePaths(dataRoot?: string): StoragePaths {
  const root = resolve(dataRoot ?? process.env.DSH_HOME ?? resolve(homedir(), '.dsh'), 'paipiange')
  return {
    root,
    database: resolve(root, 'paipiange.sqlite'),
    media: resolve(root, 'media'),
    images: resolve(root, 'media', 'images'),
    uploads: resolve(root, 'media', 'uploads'),
    articles: resolve(root, 'articles'),
    exports: resolve(root, 'exports'),
    backups: resolve(root, 'backups'),
  }
}

export function ensureStorageDirectories(paths: StoragePaths) {
  for (const directory of [paths.root, paths.media, paths.images, paths.uploads, paths.articles, paths.exports, paths.backups]) {
    mkdirSync(directory, { recursive: true })
  }
}

export function resolvePrivatePath(root: string, relativePath: string) {
  const segments = relativePath.split(/[\\/]+/)
  if (!relativePath || posix.isAbsolute(relativePath) || win32.isAbsolute(relativePath) || /[\x00-\x1f:]/.test(relativePath) || segments.includes('..')) {
    throw new Error('Invalid relative path')
  }
  const target = resolve(root, relativePath)
  const relation = relative(root, target)
  if (!relation || relation === '..' || relation.startsWith(`..${sep}`) || posix.isAbsolute(relation) || win32.isAbsolute(relation)) {
    throw new Error('Path escapes the private data root')
  }
  const canonicalRoot = realpathWithMissingSuffix(resolve(root))
  let parent = resolve(root)
  for (const segment of relation.split(sep)) {
    parent = resolve(parent, segment)
    const canonicalRelation = relative(canonicalRoot, realpathWithMissingSuffix(parent))
    if ((!canonicalRelation && parent === target) || canonicalRelation === '..' || canonicalRelation.startsWith(`..${sep}`) || posix.isAbsolute(canonicalRelation) || win32.isAbsolute(canonicalRelation)) {
      throw new Error('Path escapes the private data root')
    }
  }
  // The caller must still avoid concurrent, untrusted filesystem mutation (TOCTOU).
  return target
}

/** Resolve every existing ancestor; lstat keeps dangling links from masquerading as new paths. */
function realpathWithMissingSuffix(path: string): string {
  try {
    lstatSync(path)
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code !== 'ENOENT') throw cause
    const parent = dirname(path)
    if (parent === path) throw cause
    return resolve(realpathWithMissingSuffix(parent), relative(parent, path))
  }
  return realpathSync(path)
}
