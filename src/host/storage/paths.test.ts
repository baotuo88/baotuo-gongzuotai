import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { resolvePrivatePath } from './paths'

let temp: string
let root: string
let outside: string
beforeEach(() => {
  temp = mkdtempSync(join(tmpdir(), 'paipiange-path-test-'))
  root = join(temp, 'private')
  outside = join(temp, 'outside')
  mkdirSync(root)
  mkdirSync(outside)
})
afterEach(() => rmSync(temp, { recursive: true, force: true }))

// Junctions exercise directory realpath on Windows without requiring symlink privileges.
const linkDirectory = (target: string, path: string) => symlinkSync(target, path, process.platform === 'win32' ? 'junction' : 'dir')

describe('resolvePrivatePath real filesystem boundary', () => {
  it('allows creation of missing directories/files and a not-yet-created root', () => {
    expect(resolvePrivatePath(root, 'new/deep/image.png')).toBe(join(root, 'new', 'deep', 'image.png'))
    expect(resolvePrivatePath(join(temp, 'missing'), 'image.png')).toBe(join(temp, 'missing', 'image.png'))
  })

  it.each(['../outside/file', 'nested/../../file', '/absolute/file', 'C:\\outside\\file', 'C:relative', 'file:stream', 'bad\u0000name', 'bad\nname', '.', ''])('rejects lexical escape %j', (path) => {
    expect(() => resolvePrivatePath(root, path)).toThrow()
  })

  it('rejects both existing targets and missing targets beneath an escaping junction', () => {
    linkDirectory(outside, join(root, 'escape'))
    writeFileSync(join(outside, 'existing.png'), 'synthetic')
    expect(() => resolvePrivatePath(root, 'escape')).toThrow(/escapes/)
    expect(() => resolvePrivatePath(root, 'escape/existing.png')).toThrow(/escapes/)
    expect(() => resolvePrivatePath(root, 'escape/new/deep.png')).toThrow(/escapes/)
  })

  it('checks parents even if a later symlink points back into the root', () => {
    linkDirectory(root, join(outside, 'return'))
    linkDirectory(outside, join(root, 'escape'))
    expect(() => resolvePrivatePath(root, 'escape/return/new.png')).toThrow(/escapes/)
  })

  it('accepts internal links and a deliberately symlinked storage root', () => {
    mkdirSync(join(root, 'media'))
    linkDirectory(join(root, 'media'), join(root, 'internal'))
    expect(resolvePrivatePath(root, 'internal/new.png')).toBe(join(root, 'internal', 'new.png'))
    linkDirectory(root, join(temp, 'root-link'))
    expect(resolvePrivatePath(join(temp, 'root-link'), 'media/new.png')).toBe(join(temp, 'root-link', 'media', 'new.png'))
  })

  it('fails closed on dangling directory links', () => {
    linkDirectory(outside, join(root, 'dangling'))
    rmSync(outside, { recursive: true })
    expect(() => resolvePrivatePath(root, 'dangling/file.png')).toThrow()
  })

  it('rejects a target-file symlink outside the root', ({ skip }) => {
    writeFileSync(join(outside, 'file.png'), 'synthetic')
    try {
      symlinkSync(join(outside, 'file.png'), join(root, 'file.png'))
    } catch (cause) {
      if (process.platform === 'win32' && ['EPERM', 'EACCES', 'ENOTSUP'].includes((cause as NodeJS.ErrnoException).code ?? '')) {
        skip()
        return
      }
      throw cause
    }
    expect(() => resolvePrivatePath(root, 'file.png')).toThrow(/escapes/)
  })
})
