import { useEffect, useState, type FormEvent } from 'react'
import { PaipiangeRoot } from './PaipiangeRoot'
import './StandaloneGate.css'

type AuthState = 'checking' | 'signed-out' | 'signed-in'

export function StandaloneGate() {
  const [state, setState] = useState<AuthState>('checking')
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  const checkSession = async () => {
    try {
      const response = await fetch('/api/paipiange.auth.me', { credentials: 'same-origin' })
      const body = await response.json() as { authenticated?: boolean }
      setState(body.authenticated ? 'signed-in' : 'signed-out')
    } catch {
      setError('无法连接独立服务，请确认服务已启动后重试。')
      setState('signed-out')
    }
  }

  useEffect(() => { void checkSession() }, [])

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setBusy(true)
    setError('')
    try {
      const response = await fetch('/api/paipiange.auth.login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ password }),
      })
      const body = await response.json() as { error?: string }
      if (!response.ok) throw new Error(body.error ?? '登录失败')
      setPassword('')
      setState('signed-in')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '登录失败，请重试。')
    } finally {
      setBusy(false)
    }
  }

  const logout = async () => {
    await fetch('/api/paipiange.auth.logout', { method: 'POST', credentials: 'same-origin' }).catch(() => {})
    setState('signed-out')
  }

  if (state === 'checking') {
    return <div className="pa-root pa-auth-shell" data-theme="amber" role="status">正在连接拍片哥工作台…</div>
  }

  if (state === 'signed-in') {
    return (
      <div className="pa-authenticated-shell">
        <PaipiangeRoot />
        <button type="button" className="pa-auth-logout" onClick={() => void logout()}>退出管理</button>
      </div>
    )
  }

  return (
    <main className="pa-root pa-auth-shell" data-theme="amber">
      <section className="pa-auth-card" aria-labelledby="pa-auth-title">
        <div className="pa-auth-mark" aria-hidden="true">拍</div>
        <p className="pa-auth-eyebrow">PAIPIANGE · SELF-HOSTED</p>
        <h1 id="pa-auth-title">拍片哥工作台</h1>
        <p className="pa-auth-description">请输入部署时设置的管理员密码，进入你的本地创作空间。</p>
        <form onSubmit={submit}>
          <label htmlFor="pa-admin-password">管理员密码</label>
          <input
            id="pa-admin-password"
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            required
            minLength={12}
            autoFocus
          />
          {error && <p className="pa-auth-error" role="alert">{error}</p>}
          <button type="submit" disabled={busy || password.length < 12}>
            {busy ? '正在验证…' : '进入工作台'}
          </button>
        </form>
      </section>
    </main>
  )
}
