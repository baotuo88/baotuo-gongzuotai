import WS, { type RawData } from 'ws'

export type BrowserWsEventType = 'open' | 'error' | 'message' | 'close'

export interface BrowserWsEvent {
  type: BrowserWsEventType
  data?: string
  error?: Error
}

export interface BrowserWebSocket {
  addEventListener(type: BrowserWsEventType, listener: (event: BrowserWsEvent) => void): void
  send(data: string): void
  close(): void
}

/**
 * 浏览器风格 WebSocket（addEventListener + message.data），
 * 基于 ws 包实现，兼容 Node 20（无全局 WebSocket）。
 */
export function createBrowserWebSocket(url: string): BrowserWebSocket {
  const ws = new WS(url)
  const listeners = new Map<BrowserWsEventType, Set<(event: BrowserWsEvent) => void>>()

  const emit = (type: BrowserWsEventType, event: BrowserWsEvent) => {
    for (const listener of listeners.get(type) ?? []) listener(event)
  }

  ws.on('open', () => emit('open', { type: 'open' }))
  ws.on('error', (error: Error) => emit('error', { type: 'error', error }))
  ws.on('close', () => emit('close', { type: 'close' }))
  ws.on('message', (data: RawData) => emit('message', { type: 'message', data: data.toString() }))

  return {
    addEventListener(type, listener) {
      let set = listeners.get(type)
      if (!set) {
        set = new Set()
        listeners.set(type, set)
      }
      set.add(listener)
    },
    send(data) {
      ws.send(data)
    },
    close() {
      try {
        ws.close()
      } catch {
        /* ignore */
      }
    },
  }
}
