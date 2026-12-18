import { afterEach, describe, expect, it, vi } from 'vitest'
import { findBrowser } from '../videogen/renderer'

afterEach(() => vi.unstubAllEnvs())

describe('video browser discovery', () => {
  it('prefers an explicitly configured executable', () => {
    vi.stubEnv('PAIPIANGE_BROWSER_PATH', ' /opt/custom/chrome ')
    expect(findBrowser(() => true)?.path).toBe('/opt/custom/chrome')
  })

  it.each(['/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome-stable', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe'])('falls back to %s', (path) => {
    vi.stubEnv('PAIPIANGE_BROWSER_PATH', '/missing/browser')
    expect(findBrowser((candidate) => candidate === path)?.path).toBe(path)
  })

  it('reports missing browsers', () => {
    expect(findBrowser(() => false)).toBeNull()
  })
})
