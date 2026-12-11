import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { decryptBackupFile, encryptBackupFile, isEncryptedBackup, parseBackupKey } from './backupCrypto'

const roots: string[] = []

async function createTempRoot() {
  const root = await mkdtemp(join(tmpdir(), 'paipiange-backup-crypto-'))
  roots.push(root)
  return root
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

describe('encrypted backup files', () => {
  it('requires a 32-byte random key encoded as 64 hexadecimal characters', () => {
    expect(parseBackupKey('ab'.repeat(32))).toHaveLength(32)
    expect(() => parseBackupKey('too-short')).toThrow('64 位十六进制')
  })

  it('encrypts and decrypts a file without changing its content', async () => {
    const root = await createTempRoot()
    const key = parseBackupKey('17'.repeat(32))
    const source = join(root, 'source.sqlite')
    const encrypted = join(root, 'backup.sqlite.enc')
    const restored = join(root, 'restored.sqlite')
    const contents = Buffer.from('SQLite backup sample\0with private settings')
    await writeFile(source, contents)

    await encryptBackupFile(source, encrypted, key)
    expect(await isEncryptedBackup(encrypted)).toBe(true)
    expect((await readFile(encrypted)).includes(contents)).toBe(false)
    await decryptBackupFile(encrypted, restored, key)
    expect(await readFile(restored)).toEqual(contents)
  })

  it('rejects altered ciphertext and does not produce an accepted plaintext file', async () => {
    const root = await createTempRoot()
    const key = parseBackupKey('29'.repeat(32))
    const source = join(root, 'source.sqlite')
    const encrypted = join(root, 'backup.sqlite.enc')
    const altered = join(root, 'altered.sqlite.enc')
    const destination = join(root, 'restored.sqlite')
    await writeFile(source, Buffer.from('sensitive backup data'))
    await encryptBackupFile(source, encrypted, key)

    const bytes = await readFile(encrypted)
    bytes[20] ^= 0xff
    await writeFile(altered, bytes)
    await expect(decryptBackupFile(altered, destination, key)).rejects.toThrow()
  })
})
