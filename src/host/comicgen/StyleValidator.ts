import type { ComicAspectRatio, ComicStyleDefinition } from '../../shared/comic/types'
import { VALID_ASPECT_RATIOS } from '../../shared/comic/validation'

const FORBIDDEN_EXTENSIONS = new Set([
  '.exe', '.bat', '.cmd', '.ps1', '.psm1', '.sh', '.bash', '.zsh',
  '.py', '.pyc', '.js', '.mjs', '.cjs', '.ts', '.vbs', '.vbe',
  '.dll', '.so', '.dylib', '.msi', '.com', '.scr', '.jar', '.apk', '.app',
])

const ALLOWED_IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp'])

const SECRET_PATTERNS: Array<{ label: string; regex: RegExp }> = [
  { label: 'OpenAI/第三方 API Key', regex: /\bsk-[A-Za-z0-9_-]{16,}\b/ },
  { label: 'Anthropic Key', regex: /\bsk-ant-[A-Za-z0-9_-]{16,}\b/ },
  { label: 'AWS Access Key', regex: /\bAKIA[0-9A-Z]{16}\b/ },
  { label: 'GitHub Token', regex: /\b(?:ghp|gho|ghu|ghs|github_pat)_[A-Za-z0-9_]{20,}\b/ },
  { label: '私钥区块', regex: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/ },
  { label: 'Bearer Token 凭证', regex: /\bAuthorization\s*:\s*Bearer\s+[A-Za-z0-9._-]{16,}/i },
]

export function detectEmbeddedSecret(text: string): string | null {
  for (const rule of SECRET_PATTERNS) {
    if (rule.regex.test(text)) return rule.label
  }
  return null
}

export function isDangerousFileExtension(filePath: string): boolean {
  const lower = filePath.toLowerCase()
  for (const ext of FORBIDDEN_EXTENSIONS) {
    if (lower.endsWith(ext)) return true
  }
  return false
}

/** 校验 ZIP/JSON 内声明的相对路径：拒绝路径穿越、绝对路径、盘符、反斜杠、控制字符。 */
export function isSafePackageRelativePath(pathStr: string): boolean {
  if (!pathStr || pathStr.length > 240) return false
  if (/[\x00-\x1f\\]/.test(pathStr)) return false
  if (pathStr.startsWith('/') || pathStr.startsWith('~') || /^[a-zA-Z]:/.test(pathStr)) return false
  const segments = pathStr.split('/')
  if (segments.some((s) => s === '' || s === '.' || s === '..')) return false
  return true
}

export function isAllowedReferenceImagePath(pathStr: string): boolean {
  if (!isSafePackageRelativePath(pathStr)) return false
  const lower = pathStr.toLowerCase()
  for (const ext of ALLOWED_IMAGE_EXTENSIONS) {
    if (lower.endsWith(ext)) return true
  }
  return false
}

export function detectImageMimeFromMagic(buf: Buffer): 'image/png' | 'image/jpeg' | 'image/webp' | null {
  if (buf.length < 12) return null
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 && buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a) {
    return 'image/png'
  }
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'image/jpeg'
  }
  if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') {
    return 'image/webp'
  }
  return null
}

export interface ValidatedStyleDraft {
  style: Omit<ComicStyleDefinition, 'id' | 'isBuiltin' | 'createdAt' | 'updatedAt'>
  warnings: string[]
}

/**
 * 严格校验 style.json 结构（schemaVersion 1），兼容缺失可选字段，
 * 并阻止敏感密钥、危险远程 URL 和越权参考路径。
 */
export function validateStyleJson(raw: unknown): { ok: true; data: ValidatedStyleDraft } | { ok: false; errors: string[] } {
  const errors: string[] = []
  const warnings: string[] = []

  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, errors: ['风格 JSON 必须是对象'] }
  }

  const serialized = JSON.stringify(raw)
  const secretHit = detectEmbeddedSecret(serialized)
  if (secretHit) {
    return { ok: false, errors: [`风格配置包含疑似敏感凭证（${secretHit}），出于安全策略已拒绝导入`] }
  }

  const obj = raw as Record<string, unknown>
  const schemaVersion = obj.schemaVersion === undefined ? 1 : Number(obj.schemaVersion)
  if (!Number.isInteger(schemaVersion) || schemaVersion !== 1) {
    errors.push(`不支持的 schemaVersion：${String(obj.schemaVersion)}（当前仅支持 1）`)
  }

  const name = typeof obj.name === 'string' ? obj.name.trim() : ''
  const description = typeof obj.description === 'string' ? obj.description.trim() : ''
  if (!name && !description) {
    errors.push('风格名称 name 与风格描述 description 不能同时为空')
  }
  if (name.length > 80) errors.push('风格名称过长（最多 80 字）')
  if (description.length > 2000) errors.push('风格描述过长（最多 2000 字）')

  const category = typeof obj.category === 'string' && obj.category.trim() ? obj.category.trim().slice(0, 40) : '自定义'

  // 禁止远程 URL 自动下载与非法相对路径
  const referenceImages: string[] = []
  if (obj.referenceImages !== undefined) {
    if (!Array.isArray(obj.referenceImages)) {
      errors.push('referenceImages 必须是字符串数组')
    } else {
      if (obj.referenceImages.length > 5) warnings.push('参考图数量超过 5 张，仅保留前 5 张')
      for (const item of obj.referenceImages.slice(0, 5)) {
        if (typeof item !== 'string' || !item.trim()) {
          errors.push('referenceImages 中包含非字符串条目')
          continue
        }
        const trimmed = item.trim()
        if (/^https?:\/\//i.test(trimmed)) {
          errors.push(`禁止声明远程参考图链接（不会自动下载外部资源）：${trimmed}`)
          continue
        }
        if (!isAllowedReferenceImagePath(trimmed)) {
          errors.push(`参考图路径非法或不支持的格式：${trimmed}`)
          continue
        }
        referenceImages.push(trimmed)
      }
    }
  }

  const promptsRaw = (obj.prompts && typeof obj.prompts === 'object' && !Array.isArray(obj.prompts))
    ? obj.prompts as Record<string, unknown>
    : {}
  const positive = typeof promptsRaw.positive === 'string' ? promptsRaw.positive.trim().slice(0, 2000) : ''
  const negative = typeof promptsRaw.negative === 'string' ? promptsRaw.negative.trim().slice(0, 1200) : ''
  const character = typeof promptsRaw.character === 'string' ? promptsRaw.character.trim().slice(0, 600) : undefined
  const composition = typeof promptsRaw.composition === 'string' ? promptsRaw.composition.trim().slice(0, 600) : undefined
  const copywriting = typeof promptsRaw.copywriting === 'string' ? promptsRaw.copywriting.trim().slice(0, 600) : undefined

  if (!positive && !description) {
    errors.push('至少需要提供风格描述 description 或正向提示词 prompts.positive')
  }

  const defaultsRaw = (obj.defaults && typeof obj.defaults === 'object' && !Array.isArray(obj.defaults))
    ? obj.defaults as Record<string, unknown>
    : {}
  const rawCount = Number(defaultsRaw.pageCount ?? 6)
  const pageCount = Number.isInteger(rawCount) && rawCount >= 1 && rawCount <= 20 ? rawCount : 6
  const rawRatio = typeof defaultsRaw.aspectRatio === 'string' ? defaultsRaw.aspectRatio.trim() : '3:4'
  const aspectRatio: ComicAspectRatio = (VALID_ASPECT_RATIOS as readonly string[]).includes(rawRatio)
    ? (rawRatio as ComicAspectRatio)
    : '3:4'
  const textPlacement =
    defaultsRaw.textPlacement === 'none' ||
    defaultsRaw.textPlacement === 'bottom' ||
    defaultsRaw.textPlacement === 'bubble' ||
    defaultsRaw.textPlacement === 'top'
      ? defaultsRaw.textPlacement
      : 'bottom'

  if (obj.customNodes !== undefined || obj.installScript !== undefined || obj.autoDownload !== undefined) {
    errors.push('出于安全策略，风格包禁止包含自定义节点安装指令或自动下载配置')
  }

  if (errors.length > 0) return { ok: false, errors }

  return {
    ok: true,
    data: {
      style: {
        schemaVersion: 1,
        name: name || description.slice(0, 24),
        description,
        category,
        colors: typeof obj.colors === 'string' ? obj.colors.trim().slice(0, 400) : undefined,
        lines: typeof obj.lines === 'string' ? obj.lines.trim().slice(0, 400) : undefined,
        characterProportion: typeof obj.characterProportion === 'string' ? obj.characterProportion.trim().slice(0, 400) : undefined,
        forbidden: typeof obj.forbidden === 'string' ? obj.forbidden.trim().slice(0, 400) : undefined,
        referenceImages,
        prompts: {
          positive: positive || description,
          negative: negative || 'watermark, blurry, distorted anatomy, garbled text',
          ...(character ? { character } : {}),
          ...(composition ? { composition } : {}),
          ...(copywriting ? { copywriting } : {}),
        },
        defaults: {
          pageCount,
          aspectRatio,
          language: typeof defaultsRaw.language === 'string' && defaultsRaw.language.trim() ? defaultsRaw.language.trim() : 'zh-CN',
          dialogue: defaultsRaw.dialogue !== false,
          characterConsistency: defaultsRaw.characterConsistency !== false,
          textPlacement,
        },
      },
      warnings,
    },
  }
}
