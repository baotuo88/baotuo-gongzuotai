import { randomUUID } from 'node:crypto'
import { copyFileSync, existsSync, rmSync } from 'node:fs'
import { basename, join } from 'node:path'
import type Database from 'better-sqlite3'
import { seedBuiltinContent } from './builtinContent'
import { getSchemaVersion, latestSchemaVersion, migrateDatabase } from './migrations'
import { ensureStorageDirectories, resolvePrivatePath, resolveStoragePaths, type StoragePaths } from './paths'
import { loadBetterSqlite3 } from './nativeBinding'
import { decryptBackupFile, encryptBackupFile, isEncryptedBackup, removeFileIfPresent } from './backupCrypto'

// better-sqlite3 is a CJS module with native bindings. We load it through
// `loadBetterSqlite3()`, which prefers the platform-specific binary bundled
// into the Web server build and falls back to the development dependency.
// See nativeBinding.ts and Dockerfile for the Linux image build path.
const DatabaseCtor = loadBetterSqlite3() as typeof Database

export interface StorageOptions {
  dataRoot?: string
  /** Independent AES-256 key for new snapshots; omitted only for legacy/test hosts. */
  backupKey?: Buffer
  /** 首次建库时是否写入内置模板与灵感（默认 true，幂等）。单元测试可传 false 隔离。 */
  seedBuiltin?: boolean
}

export class PaipiangeDatabase {
  readonly db: Database.Database
  readonly paths: StoragePaths

  private constructor(db: Database.Database, paths: StoragePaths, private readonly backupKey?: Buffer) {
    this.db = db
    this.paths = paths
  }

  static async open(options: StorageOptions = {}) {
    const paths = resolveStoragePaths(options.dataRoot)
    ensureStorageDirectories(paths)
    const existed = existsSync(paths.database)
    const db = new DatabaseCtor(paths.database)

    try {
      db.pragma('foreign_keys = ON')
      db.pragma('journal_mode = WAL')
      db.pragma('busy_timeout = 5000')
      const currentVersion = getSchemaVersion(db)
      if (existed && currentVersion < latestSchemaVersion) {
        await createBackupSnapshot(db, paths.backups, `pre-migration-v${currentVersion}`, options.backupKey)
      }
      migrateDatabase(db)
      if (options.seedBuiltin !== false) seedBuiltinContent(db)
      return new PaipiangeDatabase(db, paths, options.backupKey)
    } catch (error) {
      db.close()
      throw error
    }
  }

  async createBackup(prefix = 'paipiange-backup') {
    const safePrefix = prefix.replace(/[^a-zA-Z0-9-]/g, '-').replace(/^-+|-+$/g, '') || 'paipiange-backup'
    return createBackupSnapshot(this.db, this.paths.backups, safePrefix, this.backupKey)
  }

  /**
   * Restore a backup snapshot over the live database, replacing current data.
   * Creates a "pre-restore" safety snapshot first (so the overwrite can be
   * undone), closes the active connection, copies the snapshot over the
   * database file and clears WAL/SHM sidecars. Returns metadata; the caller
   * MUST restart the plugin for the change to take effect, because the
   * in-memory repository handles still reference the now-closed connection.
   */
  async restoreBackup(filename: string, beforeReplace?: () => void) {
    if (!filename || filename.includes('/') || filename.includes('\\') || filename.includes('\0') || !(filename.endsWith('.sqlite') || filename.endsWith('.sqlite.enc'))) {
      throw new Error('无效的备份文件名')
    }
    const source = resolvePrivatePath(this.paths.backups, filename)
    if (!existsSync(source)) throw new Error('备份不存在')

    const encrypted = await isEncryptedBackup(source)
    if (filename.endsWith('.sqlite.enc') && !encrypted) throw new Error('加密备份格式无效')
    if (encrypted && !this.backupKey) throw new Error('恢复此加密备份需要配置原 PAIPIANGE_BACKUP_KEY')

    const restoreSource = encrypted
      ? resolvePrivatePath(this.paths.backups, `.restore-${randomUUID()}.sqlite.tmp`)
      : source
    if (encrypted) {
      try {
        await decryptBackupFile(source, restoreSource, this.backupKey!)
      } catch (cause) {
        await removeFileIfPresent(restoreSource).catch(() => {})
        throw new Error('备份解密或完整性校验失败，请检查备份密钥与文件是否完整', { cause })
      }
    }
    try {
      validateBackupDatabase(restoreSource)
    } catch (cause) {
      if (encrypted) await removeFileIfPresent(restoreSource).catch(() => {})
      throw new Error('备份不是有效的 SQLite 数据库，未覆盖当前数据', { cause })
    }

    // Safety net: snapshot the current DB before overwriting it.
    let preRestoreName: string
    try {
      preRestoreName = (await this.createBackup('pre-restore')).filename
    } catch (cause) {
      if (encrypted) await removeFileIfPresent(restoreSource).catch(() => {})
      throw cause
    }

    // Close the live connection so the file can be replaced cleanly.
    this.close()
    // Other services may hold a second SQLite connection to the same file.
    // Close them before replacing the database inode (important on Windows and
    // prevents stale handles after a restore on Unix-like systems).
    beforeReplace?.()

    // Replace the database file and clear WAL/SHM sidecars.
    try {
      copyFileSync(restoreSource, this.paths.database)
    } finally {
      if (encrypted) await removeFileIfPresent(restoreSource).catch(() => {})
    }
    for (const suffix of ['-wal', '-shm']) {
      const sidecar = `${this.paths.database}${suffix}`
      if (existsSync(sidecar)) rmSync(sidecar, { force: true })
    }

    const restored = new DatabaseCtor(this.paths.database)
    try {
      if (getSchemaVersion(restored) >= 9) {
        restored.prepare(`UPDATE tasks SET status = 'paused', error_code = 'backup_restored',
          error_message = '备份已恢复，请核对已生成页面与费用后手动继续'
          WHERE status IN ('queued', 'running') AND json_extract(input_json, '$.origin.kind') = 'storybook'`).run()
      }
    } finally { restored.close() }

    return { filename, preRestore: preRestoreName, restartRequired: true }
  }

  close() {
    if (this.db.open) {
      try {
        this.db.pragma('wal_checkpoint(TRUNCATE)')
      } catch {
        // checkpoint may fail if the database is read-only or already closing
      }
      this.db.close()
    }
  }
}

async function createBackupSnapshot(db: Database.Database, backupsRoot: string, prefix: string, key?: Buffer) {
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-')
  const nonce = randomUUID()
  const filename = `${prefix}-${timestamp}-${nonce}.sqlite${key ? '.enc' : ''}`
  const destination = resolvePrivatePath(backupsRoot, filename)
  if (!key) {
    await db.backup(destination)
    return { filename: basename(destination), path: destination }
  }

  const plaintext = resolvePrivatePath(backupsRoot, `.snapshot-${nonce}.sqlite.tmp`)
  try {
    await db.backup(plaintext)
    await encryptBackupFile(plaintext, destination, key)
    return { filename: basename(destination), path: destination }
  } catch (cause) {
    await removeFileIfPresent(destination).catch(() => {})
    throw cause
  } finally {
    await removeFileIfPresent(plaintext).catch(() => {})
  }
}

function validateBackupDatabase(path: string): void {
  const db = new DatabaseCtor(path, { readonly: true, fileMustExist: true })
  try {
    const result = db.prepare('PRAGMA quick_check').get() as { quick_check?: string } | undefined
    if (result?.quick_check !== 'ok') throw new Error('SQLite quick_check failed')
    getSchemaVersion(db)
  } finally {
    db.close()
  }
}
