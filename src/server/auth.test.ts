import { describe, expect, it } from 'vitest'
import { constantTimePasswordMatch, LoginRateLimiter, sessionCookieValue, SESSION_LIFETIME_SECONDS, validSession } from './auth'

describe('standalone authentication primitives', () => {
  const secret = 'test-session-secret-with-at-least-32-characters'

  it('accepts a signed, unexpired session and rejects tampering', () => {
    const expiresAt = 2_000_000_000
    const cookie = `paipiange_session=${sessionCookieValue(expiresAt, secret)}`
    expect(validSession(cookie, secret, expiresAt - 1)).toBe(true)
    expect(validSession(cookie, secret, expiresAt)).toBe(false)
    expect(validSession(`${cookie}x`, secret, expiresAt - 1)).toBe(false)
    expect(validSession(cookie, secret, expiresAt + 1)).toBe(false)
  })

  it('handles cookie lists and malformed session values safely', () => {
    const expiresAt = 2_000_000_000
    const value = sessionCookieValue(expiresAt, secret)
    expect(validSession(`theme=amber; paipiange_session=${value}`, secret, expiresAt - 1)).toBe(true)
    expect(validSession('paipiange_session=invalid', secret, expiresAt - 1)).toBe(false)
    expect(validSession(undefined, secret, expiresAt - 1)).toBe(false)
  })

  it('compares passwords without making length the only signal', () => {
    expect(constantTimePasswordMatch('correct horse battery staple', 'correct horse battery staple')).toBe(true)
    expect(constantTimePasswordMatch('wrong', 'correct horse battery staple')).toBe(false)
  })

  it('limits repeated failures and clears the limit after success', () => {
    const limiter = new LoginRateLimiter(2, 1_000)
    limiter.recordFailure('127.0.0.1', 100)
    limiter.recordFailure('127.0.0.1', 200)
    expect(limiter.check('127.0.0.1', 300)).toMatchObject({ allowed: false, retryAfterSeconds: 1 })
    limiter.clear('127.0.0.1')
    expect(limiter.check('127.0.0.1', 300)).toEqual({ allowed: true })
    expect(limiter.check('127.0.0.1', 1_200)).toEqual({ allowed: true })
  })

  it('keeps the session lifetime explicit for cookie assertions', () => {
    expect(SESSION_LIFETIME_SECONDS).toBe(7 * 24 * 60 * 60)
  })
})
