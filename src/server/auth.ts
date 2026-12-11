import { createHmac, timingSafeEqual } from 'node:crypto'

export const SESSION_LIFETIME_SECONDS = 7 * 24 * 60 * 60

function sessionSignature(expiresAt: number, secret: string): string {
  return createHmac('sha256', secret).update(String(expiresAt)).digest('base64url')
}

export function signSession(expiresAt: number, secret: string): string {
  return `${expiresAt}.${sessionSignature(expiresAt, secret)}`
}

export function validSession(cookieHeader: string | undefined, secret: string, nowSeconds = Math.floor(Date.now() / 1000)): boolean {
  const raw = cookieHeader
    ?.split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith('paipiange_session='))
    ?.slice('paipiange_session='.length)
  if (!raw) return false

  const [expiryText, signature] = raw.split('.')
  const expiresAt = Number(expiryText)
  if (!Number.isSafeInteger(expiresAt) || expiresAt <= nowSeconds || !signature) return false

  const expectedBuffer = Buffer.from(sessionSignature(expiresAt, secret))
  const actualBuffer = Buffer.from(signature)
  return actualBuffer.length === expectedBuffer.length && timingSafeEqual(actualBuffer, expectedBuffer)
}

export function constantTimePasswordMatch(candidate: string, expected: string): boolean {
  const left = Buffer.from(candidate)
  const right = Buffer.from(expected)
  const size = Math.max(left.length, right.length, 1)
  const paddedLeft = Buffer.alloc(size)
  const paddedRight = Buffer.alloc(size)
  left.copy(paddedLeft)
  right.copy(paddedRight)
  return timingSafeEqual(paddedLeft, paddedRight) && left.length === right.length
}

export class LoginRateLimiter {
  private readonly attempts = new Map<string, { count: number; resetAt: number }>()

  constructor(private readonly limit = 10, private readonly windowMs = 60_000) {}

  check(address: string, now = Date.now()): { allowed: boolean; retryAfterSeconds?: number } {
    this.prune(now)
    const current = this.attempts.get(address)
    if (!current || current.resetAt <= now || current.count < this.limit) return { allowed: true }
    return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil((current.resetAt - now) / 1000)) }
  }

  recordFailure(address: string, now = Date.now()): void {
    const current = this.attempts.get(address)
    if (!current || current.resetAt <= now) {
      this.attempts.set(address, { count: 1, resetAt: now + this.windowMs })
      return
    }
    this.attempts.set(address, { count: current.count + 1, resetAt: current.resetAt })
  }

  clear(address: string): void {
    this.attempts.delete(address)
  }

  private prune(now: number): void {
    if (this.attempts.size <= 10_000) return
    for (const [address, value] of this.attempts) {
      if (value.resetAt <= now) this.attempts.delete(address)
    }
  }
}

export function sessionCookieValue(expiresAt: number, secret: string): string {
  return signSession(expiresAt, secret)
}
