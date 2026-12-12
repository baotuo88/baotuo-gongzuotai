import { createServer } from 'node:http'
import { afterEach, describe, expect, it } from 'vitest'
import { LoginRateLimiter } from './auth'
import { dispatchStandaloneApiRoute } from './apiDispatcher'
import { handlePublicRoute } from './publicRoutes'

const adminPassword = 'test-admin-password-long-enough'
const sessionSecret = 'test-session-secret-long-enough-for-hmac-signing'
const servers: ReturnType<typeof createServer>[] = []

async function startServer(options: { secure?: boolean; limiter?: LoginRateLimiter } = {}) {
  const config = {
    adminPassword,
    sessionSecret,
    cookieSecure: options.secure ?? false,
    loginRateLimiter: options.limiter ?? new LoginRateLimiter(),
  }
  const routes = new Map([[
    '/api/paipiange.settings',
    {
      handler(_request: import('node:http').IncomingMessage, response: import('node:http').ServerResponse) {
        response.writeHead(200, { 'Content-Type': 'application/json' })
        response.end(JSON.stringify({ secretProjection: 'only-for-authenticated-admin' }))
      },
    },
  ]])
  const server = createServer(async (request, response) => {
    const path = new URL(request.url ?? '/', 'http://localhost').pathname
    const handled = await handlePublicRoute(request, response, path, config)
    if (!handled) {
      await dispatchStandaloneApiRoute(request, response, path, routes, sessionSecret)
    }
  })
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('测试服务未能绑定随机端口')
  return `http://127.0.0.1:${address.port}`
}

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve())
  })))
})

describe('standalone public HTTP routes', () => {
  it('issues a protected session cookie after password login', async () => {
    const base = await startServer({ secure: true })
    const response = await fetch(`${base}/api/paipiange.auth.login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: adminPassword }),
    })
    const cookie = response.headers.get('set-cookie') ?? ''
    expect(response.status).toBe(200)
    expect(cookie).toContain('HttpOnly')
    expect(cookie).toContain('SameSite=Strict')
    expect(cookie).toContain('Secure')

    const session = await fetch(`${base}/api/paipiange.auth.me`, { headers: { Cookie: cookie.split(';')[0] } })
    expect(await session.json()).toEqual({ authenticated: true })

    const protectedWithoutCookie = await fetch(`${base}/api/paipiange.settings`)
    expect(protectedWithoutCookie.status).toBe(401)
    expect(await protectedWithoutCookie.json()).toEqual({ error: '未授权' })

    const protectedWithCookie = await fetch(`${base}/api/paipiange.settings`, { headers: { Cookie: cookie.split(';')[0] } })
    expect(protectedWithCookie.status).toBe(200)
    expect(await protectedWithCookie.json()).toEqual({ secretProjection: 'only-for-authenticated-admin' })
  })

  it('rejects incorrect credentials and throttles repeated attempts', async () => {
    const base = await startServer({ limiter: new LoginRateLimiter(2, 60_000) })
    const login = () => fetch(`${base}/api/paipiange.auth.login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'incorrect password' }),
    })
    expect((await login()).status).toBe(401)
    expect((await login()).status).toBe(401)
    const throttled = await login()
    expect(throttled.status).toBe(429)
    expect(throttled.headers.get('retry-after')).toBeTruthy()
  })

  it('keeps the health check public and requires a session for business APIs', async () => {
    const base = await startServer()
    expect((await fetch(`${base}/healthz`)).status).toBe(200)
    expect((await fetch(`${base}/api/paipiange.health`)).status).toBe(401)
    expect((await fetch(`${base}/api/paipiange.settings`)).status).toBe(401)
  })

  it('clears the session cookie on logout', async () => {
    const base = await startServer()
    const response = await fetch(`${base}/api/paipiange.auth.logout`, { method: 'POST' })
    expect(response.headers.get('set-cookie')).toContain('Max-Age=0')
  })
})
