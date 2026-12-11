import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { appendFile, open, stat, unlink, writeFile } from 'node:fs/promises'
import { createReadStream, createWriteStream } from 'node:fs'
import { pipeline } from 'node:stream/promises'

const MAGIC = Buffer.from('PAIPBK01')
const IV_BYTES = 12
const TAG_BYTES = 16
const HEADER_BYTES = MAGIC.length + IV_BYTES

/** The deployment key is a randomly generated 32-byte value encoded as hex. */
export function parseBackupKey(value: string | undefined): Buffer {
  const normalized = value?.trim() ?? ''
  if (!/^[a-f\d]{64}$/i.test(normalized)) {
    throw new Error('PAIPIANGE_BACKUP_KEY 必须是 64 位十六进制字符串（32 个随机字节）')
  }
  return Buffer.from(normalized, 'hex')
}

export async function isEncryptedBackup(path: string): Promise<boolean> {
  const file = await open(path, 'r')
  try {
    const prefix = Buffer.alloc(MAGIC.length)
    const { bytesRead } = await file.read(prefix, 0, prefix.length, 0)
    return bytesRead === MAGIC.length && prefix.equals(MAGIC)
  } finally {
    await file.close()
  }
}

export async function encryptBackupFile(source: string, destination: string, key: Buffer): Promise<void> {
  if (key.length !== 32) throw new Error('备份加密密钥长度无效')
  const iv = randomBytes(IV_BYTES)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  await writeFile(destination, Buffer.concat([MAGIC, iv]), { flag: 'wx', mode: 0o600 })
  await pipeline(createReadStream(source), cipher, createWriteStream(destination, { flags: 'a' }))
  await appendFile(destination, cipher.getAuthTag())
}

export async function decryptBackupFile(source: string, destination: string, key: Buffer): Promise<void> {
  if (key.length !== 32) throw new Error('备份加密密钥长度无效')
  const fileStat = await stat(source)
  if (fileStat.size < HEADER_BYTES + TAG_BYTES) throw new Error('加密备份文件已损坏或格式无效')

  const file = await open(source, 'r')
  let header: Buffer
  let tag: Buffer
  try {
    header = Buffer.alloc(HEADER_BYTES)
    tag = Buffer.alloc(TAG_BYTES)
    const headerRead = await file.read(header, 0, HEADER_BYTES, 0)
    const tagRead = await file.read(tag, 0, TAG_BYTES, fileStat.size - TAG_BYTES)
    if (headerRead.bytesRead !== HEADER_BYTES || tagRead.bytesRead !== TAG_BYTES || !header.subarray(0, MAGIC.length).equals(MAGIC)) {
      throw new Error('加密备份文件头无效')
    }
  } finally {
    await file.close()
  }

  const iv = header.subarray(MAGIC.length)
  const decipher = createDecipheriv('aes-256-gcm', key, iv)
  decipher.setAuthTag(tag)
  await pipeline(createReadStream(source, { start: HEADER_BYTES, end: fileStat.size - TAG_BYTES - 1 }), decipher, createWriteStream(destination, { flags: 'wx', mode: 0o600 }))
}

export async function removeFileIfPresent(path: string): Promise<void> {
  await unlink(path).catch((cause: NodeJS.ErrnoException) => {
    if (cause.code !== 'ENOENT') throw cause
  })
}
