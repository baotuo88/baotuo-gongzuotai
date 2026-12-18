import { accessSync, constants, statSync } from 'node:fs'

export interface BrowserBin {
  path: string
  label: string
}

function executable(path: string): boolean {
  try {
    accessSync(path, constants.X_OK)
    return statSync(path).isFile()
  } catch {
    return false
  }
}

/** Shared by local video, comic and book rendering, including the Docker image. */
export function findBrowser(isAvailable = executable): BrowserBin | null {
  const configured = process.env.PAIPIANGE_BROWSER_PATH?.trim()
  if (configured && isAvailable(configured)) return { path: configured, label: 'Chromium' }
  const candidates: BrowserBin[] = [
    { path: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', label: 'Microsoft Edge' },
    { path: 'C:/Program Files/Microsoft/Edge/Application/msedge.exe', label: 'Microsoft Edge' },
    { path: 'C:/Program Files/Google/Chrome/Application/chrome.exe', label: 'Google Chrome' },
    { path: 'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe', label: 'Google Chrome' },
    { path: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', label: 'Google Chrome' },
    { path: '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge', label: 'Microsoft Edge' },
    { path: '/usr/bin/google-chrome', label: 'Google Chrome' },
    { path: '/usr/bin/google-chrome-stable', label: 'Google Chrome' },
    { path: '/usr/bin/chromium', label: 'Chromium' },
    { path: '/usr/bin/chromium-browser', label: 'Chromium' },
    { path: '/usr/bin/microsoft-edge', label: 'Microsoft Edge' },
  ]
  return candidates.find(({ path }) => isAvailable(path)) ?? null
}
