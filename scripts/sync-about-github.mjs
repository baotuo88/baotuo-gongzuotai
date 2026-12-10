#!/usr/bin/env node
/**
 * 同步「关于」页的 GitHub 开源项目列表到前端打包目录。
 *
 * 数据来源（二选一，均写入 src/client/app/about/）：
 *   1. 本地 ai_prompt_ppg 仓库：  node scripts/sync-about-github.mjs --source <ai_prompt_ppg 仓库目录>
 *   2. 在线站点：                node scripts/sync-about-github.mjs --online [baseUrl]
 *
 * 无参数时依次尝试：环境变量 PAIPIANGE_WELFARE_SOURCE → 本仓库旁的
 * `../../go/ai_prompt_ppg` 常见路径。找不到或校验失败则报错退出，不写任何文件。
 *
 * 产出：
 *   - githubProjects.data.ts   仓库列表（data/github-projects.json 转换后）
 *   - manifest.json            同步时间与来源
 *
 * 站点内页链接覆盖（siteUrl）：部分仓库在 paipiange.com 有专属页面，
 * 前端优先跳 siteUrl，其次跳 GitHub 仓库地址。映射集中维护在 LINK_OVERRIDES。
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { dirname, basename, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { get } from 'node:https'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const TARGET_DIR = join(ROOT, 'src/client/app/about')
const PREFERRED_SOURCE = process.env.PAIPIANGE_WELFARE_SOURCE ?? join(ROOT, '..', '..', 'go', 'ai_prompt_ppg')
const DEFAULT_ONLINE_BASE = 'https://paipiange.com'
const SOURCE_FILE = 'github-projects.json'

/** paipiange.com 上有专属页面的仓库：优先跳站内页，其余走 GitHub。 */
const LINK_OVERRIDES = {
  nvzhuang: 'https://paipiange.com/nvzhuang_detail.html',
}

/** 夸克网盘下载链接映射（按仓库名匹配，同步时自动保留）。 */
const QUARK_DRIVE_LINKS = {
  nvzhuang: 'https://pan.quark.cn/s/a914f76fac0b',
  'uncensored-nsfw-ai-zh': 'https://pan.quark.cn/s/8f3bfe06be85',
  'ai-pose-gallery-zh': 'https://pan.quark.cn/s/eba182fb00f8',
  gongzuotai: 'https://pan.quark.cn/s/133dc99621de#/list/share',
  xiaojiejie: 'https://pan.quark.cn/s/60354ccca65b',
  desktopdance: 'https://pan.quark.cn/s/56814a96451c',
  x_view_post_history: 'https://pan.quark.cn/s/1645dc5943cb',
  'jellykit-i18n': 'https://pan.quark.cn/s/0da50faa5a93',
  'xiaodou-codes': 'https://pan.quark.cn/s/bdd8b3779f31',
  av: 'https://pan.quark.cn/s/1e5ff44f4793',
  WeChatDataAnalysis: 'https://pan.quark.cn/s/91dd6f07449d',
  'dafeiyu-ai-vtuber': 'https://pan.quark.cn/s/2e0a22d962d2',
  'qwen21-nsfw-pose-skill': 'https://pan.quark.cn/s/b78dad17cbbe',
  fun: 'https://pan.quark.cn/s/14e09bb609af',
  chrome_extension: 'https://pan.quark.cn/s/62f0c2858331',
  'AI-Coding-Guide-Zh': 'https://pan.quark.cn/s/a904a9d66832',
  'xilo-opus-video': 'https://pan.quark.cn/s/5e49f039127e',
  wewrite: 'https://pan.quark.cn/s/4c6acb3a30ee',
  'wechat-radar': 'https://pan.quark.cn/s/c753e40e5a8f',
  'wechat-data-dashboard': 'https://pan.quark.cn/s/0665f2d953f4',
}

function parseArgs(argv) {
  const args = { source: null, online: false, base: DEFAULT_ONLINE_BASE }
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--source') args.source = argv[++i]
    else if (argv[i] === '--online') {
      args.online = true
      if (argv[i + 1] && !argv[i + 1].startsWith('--')) args.base = argv[++i].replace(/\/+$/, '')
    }
    else if (argv[i] === '--help' || argv[i] === '-h') { printHelp(); process.exit(0) }
    else { console.error(`[sync-about-github] 未知参数: ${argv[i]}`); printHelp(); process.exit(1) }
  }
  return args
}

function printHelp() {
  console.log(`用法:
  node scripts/sync-about-github.mjs --source <ai_prompt_ppg 仓库目录>
  node scripts/sync-about-github.mjs --online [baseUrl，默认 ${DEFAULT_ONLINE_BASE}]
  node scripts/sync-about-github.mjs            # 尝试本地常见路径（含 PAIPIANGE_WELFARE_SOURCE）`)
}

function validateProjects(raw) {
  const data = JSON.parse(raw)
  const projects = Array.isArray(data.projects) ? data.projects : null
  if (!projects || projects.length === 0) throw new Error('github-projects.json 缺少非空 projects 数组')
  for (const item of projects) {
    if (typeof item.name !== 'string' || !item.name.trim()) throw new Error('存在缺少 name 的仓库记录')
    if (typeof item.url !== 'string' || !/^https:\/\/github\.com\//i.test(item.url)) throw new Error(`仓库 ${String(item.name)} 缺少合法的 GitHub url`)
  }
  return { generatedAt: String(data.generatedAt ?? ''), projects }
}

function findLocalSource(argv) {
  const candidates = argv.source ? [resolve(argv.source)] : [PREFERRED_SOURCE]
  for (const dir of candidates) {
    const file = join(dir, 'data', SOURCE_FILE)
    if (existsSync(file)) return { kind: 'local', file, label: basename(dir) }
  }
  return null
}

function fetchJson(url, redirects = 0) {
  return new Promise((resolveFetch, reject) => {
    if (redirects > 3) { reject(new Error(`${url} 重定向次数过多`)); return }
    const request = get(url, { headers: { accept: 'application/json', 'user-agent': 'paipiange-workbench-sync' } }, (response) => {
      if (response.statusCode >= 300 && response.statusCode < 400 && response.headers.location) {
        response.resume()
        const next = new URL(response.headers.location, url).toString()
        resolveFetch(fetchJson(next, redirects + 1))
        return
      }
      if (response.statusCode !== 200) {
        response.resume()
        reject(new Error(`${url} 返回 HTTP ${response.statusCode}`))
        return
      }
      const chunks = []
      response.on('data', (chunk) => chunks.push(chunk))
      response.on('end', () => resolveFetch(Buffer.concat(chunks).toString('utf8')))
    })
    request.on('error', reject)
    request.setTimeout(60_000, () => request.destroy(new Error(`${url} 请求超时`)))
  })
}

async function loadRaw(argv) {
  const local = findLocalSource(argv)
  if (local) return { source: { kind: 'local', path: local.label }, raw: await readFile(local.file, 'utf8') }
  if (argv.online) {
    return { source: { kind: 'online', url: argv.base }, raw: await fetchJson(`${argv.base}/data/${SOURCE_FILE}`) }
  }
  throw new Error('未找到本地 ai_prompt_ppg 仓库。请用 --source 指定目录，或用 --online 从线上同步。')
}

async function main() {
  const argv = parseArgs(process.argv.slice(2))
  const { source, raw } = await loadRaw(argv)
  const { generatedAt, projects } = validateProjects(raw)

  const records = projects.map((item) => ({
    name: item.name,
    description: String(item.description ?? ''),
    stars: Number(item.stars) || 0,
    language: typeof item.language === 'string' && item.language ? item.language : null,
    url: item.url,
    siteUrl: LINK_OVERRIDES[item.name] ?? null,
    quarkUrl: QUARK_DRIVE_LINKS[item.name] ?? null,
    isFork: !!item.isFork,
    nsfw: !!item.nsfw,
  }))

  await mkdir(TARGET_DIR, { recursive: true })
  const moduleSource = `// 由 scripts/sync-about-github.mjs 自动生成，勿手改。
export interface GithubProjectRecord {
  name: string
  description: string
  stars: number
  language: string | null
  url: string
  siteUrl: string | null
  quarkUrl: string | null
  isFork: boolean
  nsfw: boolean
}

export const githubProjectsMeta = {
  generatedAt: ${JSON.stringify(generatedAt)},
  source: ${JSON.stringify(source)},
}

export const githubProjects: GithubProjectRecord[] = ${JSON.stringify(records, null, 2)}
`
  await writeFile(join(TARGET_DIR, 'githubProjects.data.ts'), moduleSource)
  await writeFile(join(TARGET_DIR, 'manifest.json'), `${JSON.stringify({
    generatedAt: new Date().toISOString(),
    source,
    datasets: { githubProjects: { file: 'githubProjects.data.ts', count: records.length } },
  }, null, 2)}\n`)

  console.log(`[sync-about-github][OK] 开源项目 ${records.length} 条（数据日期 ${generatedAt || '未知'}）`)
  console.log(`[sync-about-github][OK] 来源: ${source.kind === 'local' ? source.path : source.url}`)
  console.log(`[sync-about-github][OK] 输出: ${TARGET_DIR}`)
}

main().catch((error) => {
  console.error(`[sync-about-github][FAIL] ${error.message}`)
  process.exit(1)
})
