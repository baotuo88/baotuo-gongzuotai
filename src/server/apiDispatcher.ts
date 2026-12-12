import type { IncomingMessage, ServerResponse } from 'node:http'
import { validSession } from './auth'

export interface StandaloneApiRoute {
  handler: (request: IncomingMessage, response: ServerResponse) => void | Promise<void>
}

export async function dispatchStandaloneApiRoute(
  request: IncomingMessage,
  response: ServerResponse,
  pathname: string,
  routes: ReadonlyMap<string, StandaloneApiRoute>,
  sessionSecret: string,
): Promise<void> {
  if (!validSession(request.headers.cookie, sessionSecret)) {
    json(response, 401, { error: '未授权' })
    return
  }

  const route = routes.get(pathname)
  if (!route) {
    json(response, 404, { error: 'API 路由不存在' })
    return
  }

  try {
    await route.handler(request, response)
  } catch (error) {
    if (!response.headersSent) {
      json(response, 500, { error: error instanceof Error ? error.message : String(error) })
    } else {
      response.end()
    }
  }
}

function json(response: ServerResponse, status: number, payload: unknown): void {
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  })
  response.end(JSON.stringify(payload))
}
