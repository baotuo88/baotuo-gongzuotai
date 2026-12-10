import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { createHmac, timingSafeEqual } from 'node:crypto'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { extname, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { apply } from '../host/index'
import { PaipiangeDatabase } from '../host/storage/database'
import { SettingsRepository } from '../host/storage/SettingsRepository'
import type { LlmService } from '../host/textgen/types'
import { OpenAiLlmService } from './openAiLlmService'

const dataRoot = process.env.PAIPIANGE_DATA_DIR?.trim() || './data'
const adminPassword = process.env.PAIPIANGE_ADMIN_PASSWORD ?? ''
const sessionSecret = process.env.PAIPIANGE_SESSION_SECRET ?? ''
const port = Number(process.env.PORT) || 8080
const host = process.env.HOST?.trim() || '0.0.0.0'
const sessionCookie = 'paipiange_session'
const sessionLifetimeSeconds = 7 * 24 * 60 * 60
const loginAttempts = new Map<string, { count: number; resetAt: number }>()
const webRoot = resolve(dirnameFromHere(), '../dist')
const mimeTypes: Record<string, string> = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
}

if (!adminPassword || adminPassword.length < 12) {
  throw new Error('启动前请设置至少 12 位的 PAIPIANGE_ADMIN_PASSWORD')
}
if (!sessionSecret || sessionSecret.length < 32) {
  throw new Error('启动前请设置至少 32 位随机值的 PAIPIANGE_SESSION_SECRET')
}
if (!existsSync(webRoot)) throw new Error(`Web 构建目录不存在：${webRoot}；请先运行 pnpm build`)

function dirnameFromHere(): string {
  return resolve(fileURLToPath(new URL('.', import.meta.url)))
}

type StandaloneRoute = {
  kind: 'exact' | 'prefix'
  path: string
  handler: (req: IncomingMessage, res: ServerResponse) => void | Promise<void>
}

function signSession(expiresAt: number): string {
  const payload = String(expiresAt)
  const signature = createHmac('sha256', sessionSecret).update(payload).digest('base64url')
  return `${payload}.${signature}`
}

function validSession(request: IncomingMessage): boolean {
  const cookieHeader = request.headers.cookie ?? ''
  const raw = cookieHeader.split(';').map((part) => part.trim()).find((part) => part.startsWith(`${sessionCookie}=`))?.slice(sessionCookie.length + 1)
  if (!raw) return false
  const [expiryText, signature] = raw.split('.')
  const expiresAt = Number(expiryText)
  if (!Number.isSafeInteger(expiresAt) || expiresAt < Math.floor(Date.now() / 1000) || !signature) return false
  const expected = signSession(expiresAt).split('.')[1]
  const actualBuffer = Buffer.from(signature)
  const expectedBuffer = Buffer.from(expected)
  return actualBuffer.length === expectedBuffer.length && timingSafeEqual(actualBuffer, expectedBuffer)
}

function constantTimePasswordMatch(candidate: string): boolean {
  const left = Buffer.from(candidate)
  const right = Buffer.from(adminPassword)
  const size = Math.max(left.length, right.length, 1)
  const paddedLeft = Buffer.alloc(size)
  const paddedRight = Buffer.alloc(size)
  left.copy(paddedLeft)
  right.copy(paddedRight)
  return timingSafeEqual(paddedLeft, paddedRight) && left.length === right.length
}

async function readJson(request: IncomingMessage): Promise<Record<string, unknown> | null> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    size += buffer.length
    if (size > 16 * 1024) throw new Error('请求体过大')
    chunks.push(buffer)
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
  } catch {
    return null
  }
}

function json(response: ServerResponse, status: number, payload: unknown, headers: Record<string, string> = {}): void {
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
    ...headers,
  })
  response.end(JSON.stringify(payload))
}

function sendStatic(response: ServerResponse, pathname: string): void {
  let decoded: string
  try {
    decoded = decodeURIComponent(pathname)
  } catch {
    json(response, 400, { error: '页面路径无效' })
    return
  }
  const candidate = resolve(webRoot, `.${decoded}`)
  const isWithinWebRoot = candidate === webRoot || candidate.startsWith(`${webRoot}${sep}`)
  const file = isWithinWebRoot && existsSync(candidate) && statSync(candidate).isFile()
    ? candidate
    : resolve(webRoot, 'index.html')
  if (!existsSync(file)) {
    json(response, 404, { error: 'Web 页面未找到' })
    return
  }
  response.writeHead(200, {
    'Content-Type': mimeTypes[extname(file).toLowerCase()] ?? 'application/octet-stream',
    'Cache-Control': file.endsWith('index.html') ? 'no-cache' : 'public, max-age=31536000, immutable',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'same-origin',
  })
  response.end(readFileSync(file))
}

async function main(): Promise<void> {
  // A second SQLite connection lets the standalone LLM adapter resolve the
  // same server-side backend settings used by the existing settings UI.
  const configStorage = await PaipiangeDatabase.open({ dataRoot })
  const settings = new SettingsRepository(configStorage.db)
  const llm: LlmService = new OpenAiLlmService(() => settings.listBackendsWithSecrets())
  const routes = new Map<string, StandaloneRoute>()
  let cleanup: (() => void) | undefined
  let restartProcess: (() => void) | undefined

  const context = {
    webServer: {
      register(route: StandaloneRoute) {
        if (route.kind !== 'exact') throw new Error(`不支持的路由类型：${route.kind}`)
        routes.set(route.path, route)
        return () => routes.delete(route.path)
      },
    },
    connection: {
      requestRejection(request: IncomingMessage) {
        return validSession(request) ? undefined : { status: 401 }
      },
    },
    llm,
    effect(effect: () => (() => void) | void) {
      const dispose = effect()
      if (typeof dispose === 'function') cleanup = dispose
      return () => cleanup?.()
    },
  }

  try {
    await apply(context as unknown as Parameters<typeof apply>[0], {
      dataRoot,
      requestRestart: () => restartProcess?.(),
      beforeRestoreReplace: () => configStorage.close(),
    })
    const server = createServer(async (request, response) => {
      response.setHeader('X-Content-Type-Options', 'nosniff')
      response.setHeader('X-Frame-Options', 'DENY')
      response.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin')
      response.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()')
      const url = new URL(request.url ?? '/', `http://${request.headers.host ?? 'localhost'}`)
      if (url.pathname === '/healthz' && request.method === 'GET') {
        json(response, 200, { ok: true })
        return
      }
      if (url.pathname === '/api/paipiange.auth.login' && request.method === 'POST') {
        const address = request.socket.remoteAddress ?? 'unknown'
        const now = Date.now()
        const attempts = loginAttempts.get(address)
        if (loginAttempts.size > 10_000) {
          for (const [key, value] of loginAttempts) if (value.resetAt <= now) loginAttempts.delete(key)
        }
        if (attempts && attempts.resetAt > now && attempts.count >= 10) {
          json(response, 429, { error: '登录尝试过多，请稍后再试。' }, { 'Retry-After': String(Math.ceil((attempts.resetAt - now) / 1000)) })
          return
        }
        const body = await readJson(request).catch(() => null)
        const candidate = typeof body?.password === 'string' ? body.password : ''
        if (!constantTimePasswordMatch(candidate)) {
          const current = attempts && attempts.resetAt > now ? attempts : { count: 0, resetAt: now + 60_000 }
          loginAttempts.set(address, { count: current.count + 1, resetAt: current.resetAt })
          json(response, 401, { error: '管理员密码不正确' })
          return
        }
        loginAttempts.delete(address)
        const expiresAt = Math.floor(Date.now() / 1000) + sessionLifetimeSeconds
        const secure = process.env.PAIPIANGE_COOKIE_SECURE === 'true' ? '; Secure' : ''
        json(response, 200, { ok: true }, {
          'Set-Cookie': `${sessionCookie}=${signSession(expiresAt)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${sessionLifetimeSeconds}${secure}`,
        })
        return
      }
      if (url.pathname === '/api/paipiange.auth.me' && request.method === 'GET') {
        json(response, 200, { authenticated: validSession(request) })
        return
      }
      if (url.pathname === '/api/paipiange.auth.logout' && request.method === 'POST') {
        const secure = process.env.PAIPIANGE_COOKIE_SECURE === 'true' ? '; Secure' : ''
        json(response, 200, { ok: true }, { 'Set-Cookie': `${sessionCookie}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${secure}` })
        return
      }

      if (url.pathname.startsWith('/api/')) {
        const route = routes.get(url.pathname)
        if (route) {
          try {
            await route.handler(request, response)
          } catch (error) {
            if (!response.headersSent) json(response, 500, { error: error instanceof Error ? error.message : String(error) })
            else response.end()
          }
          return
        }
        json(response, 404, { error: 'API 路由不存在' })
        return
      }
      sendStatic(response, url.pathname)
    })

    server.requestTimeout = 10 * 60 * 1000
    server.headersTimeout = 60 * 1000
    server.listen(port, host, () => console.info(`[paipiange] Web 服务已启动：${host}:${port}`))

    let shuttingDown = false
    const shutdown = () => {
      if (shuttingDown) return
      shuttingDown = true
      server.close(() => {
        cleanup?.()
        configStorage.close()
        process.exit(0)
      })
    }
    restartProcess = shutdown
    process.once('SIGINT', shutdown)
    process.once('SIGTERM', shutdown)
  } catch (error) {
    cleanup?.()
    configStorage.close()
    throw error
  }
}

void main().catch((error) => {
  console.error('[paipiange] 启动失败：', error)
  process.exitCode = 1
})
