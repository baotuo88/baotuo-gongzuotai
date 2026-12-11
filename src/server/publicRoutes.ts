import type { IncomingMessage, ServerResponse } from 'node:http'
import { constantTimePasswordMatch, LoginRateLimiter, SESSION_LIFETIME_SECONDS, sessionCookieValue, validSession } from './auth'

export interface PublicRouteConfig {
  adminPassword: string
  sessionSecret: string
  cookieSecure: boolean
  loginRateLimiter: LoginRateLimiter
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

export async function handlePublicRoute(
  request: IncomingMessage,
  response: ServerResponse,
  pathname: string,
  config: PublicRouteConfig,
): Promise<boolean> {
  if (pathname === '/healthz' && request.method === 'GET') {
    json(response, 200, { ok: true })
    return true
  }

  if (pathname === '/api/paipiange.auth.login' && request.method === 'POST') {
    const address = request.socket.remoteAddress ?? 'unknown'
    const now = Date.now()
    const rate = config.loginRateLimiter.check(address, now)
    if (!rate.allowed) {
      json(response, 429, { error: '登录尝试过多，请稍后再试。' }, { 'Retry-After': String(rate.retryAfterSeconds) })
      return true
    }

    const body = await readJson(request).catch(() => null)
    const candidate = typeof body?.password === 'string' ? body.password : ''
    if (!constantTimePasswordMatch(candidate, config.adminPassword)) {
      config.loginRateLimiter.recordFailure(address, now)
      json(response, 401, { error: '管理员密码不正确' })
      return true
    }

    config.loginRateLimiter.clear(address)
    const expiresAt = Math.floor(Date.now() / 1000) + SESSION_LIFETIME_SECONDS
    const secure = config.cookieSecure ? '; Secure' : ''
    json(response, 200, { ok: true }, {
      'Set-Cookie': `paipiange_session=${sessionCookieValue(expiresAt, config.sessionSecret)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_LIFETIME_SECONDS}${secure}`,
    })
    return true
  }

  if (pathname === '/api/paipiange.auth.me' && request.method === 'GET') {
    json(response, 200, { authenticated: validSession(request.headers.cookie, config.sessionSecret) })
    return true
  }

  if (pathname === '/api/paipiange.auth.logout' && request.method === 'POST') {
    const secure = config.cookieSecure ? '; Secure' : ''
    json(response, 200, { ok: true }, {
      'Set-Cookie': `paipiange_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${secure}`,
    })
    return true
  }

  return false
}
