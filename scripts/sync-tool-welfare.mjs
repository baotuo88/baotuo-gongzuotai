#!/usr/bin/env node
/**
 * 同步「工具羊毛」数据集到前端打包目录。
 *
 * 数据来源（二选一，均写入 src/client/app/toolWelfare/datasets/）：
 *   1. 本地 ai_prompt_ppg 仓库：  node scripts/sync-tool-welfare.mjs --source <ai_prompt_ppg 仓库目录>
 *   2. 在线站点：                node scripts/sync-tool-welfare.mjs --online [baseUrl]
 *
 * 无参数时依次尝试：环境变量 PAIPIANGE_WELFARE_SOURCE → 本仓库旁的
 * `../../go/ai_prompt_ppg` 常见路径。找不到或校验失败则报错退出，不写任何文件。
 *
 * 产出：
 *   - software.data.ts  免费工具（data/software.json 原样）
 *   - websites.data.ts  有趣的网站（data/websites.json 原样）
 *   - welfare.data.ts   福利羊毛（data/welfare.json 原样）
 *   - manifest.json     同步时间、来源与条数（前端据此展示数据来源）
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { dirname, basename, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { get } from 'node:https'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const TARGET_DIR = join(ROOT, 'src/client/app/toolWelfare/datasets')
const PREFERRED_SOURCE = process.env.PAIPIANGE_WELFARE_SOURCE ?? join(ROOT, '..', '..', 'go', 'ai_prompt_ppg')
const DEFAULT_ONLINE_BASE = 'https://paipiange.com'

const DATASETS = [
  { key: 'software', file: 'software.json', label: '免费工具' },
  { key: 'websites', file: 'websites.json', label: '有趣的网站' },
  { key: 'welfare', file: 'welfare.json', label: '福利羊毛' },
]

function parseArgs(argv) {
  const args = { source: null, online: false, base: DEFAULT_ONLINE_BASE }
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--source') args.source = argv[++i]
    else if (argv[i] === '--online') {
      args.online = true
      if (argv[i + 1] && !argv[i + 1].startsWith('--')) args.base = argv[++i].replace(/\/+$/, '')
    }
    else if (argv[i] === '--help' || argv[i] === '-h') { printHelp(); process.exit(0) }
    else { console.error(`[sync-tool-welfare] 未知参数: ${argv[i]}`); printHelp(); process.exit(1) }
  }
  return args
}

function printHelp() {
  console.log(`用法:
  node scripts/sync-tool-welfare.mjs --source <ai_prompt_ppg 仓库目录>
  node scripts/sync-tool-welfare.mjs --online [baseUrl，默认 ${DEFAULT_ONLINE_BASE}]
  node scripts/sync-tool-welfare.mjs            # 尝试本地常见路径（含 PAIPIANGE_WELFARE_SOURCE）`)
}

/**
 * 校验数据集基本形状。返回 { count, data }；不合法抛错。
 */
function validateDataset(label, raw) {
  const data = JSON.parse(raw)
  if (!Array.isArray(data) || data.length === 0) {
    throw new Error(`${label} 缺少非空数组`)
  }
  for (const item of data) {
    if (typeof item.slug !== 'string' || !item.slug.trim()) throw new Error(`${label} 存在缺少 slug 的记录`)
    if (typeof item.name !== 'string' || !item.name.trim()) throw new Error(`${label} 存在缺少 name 的记录（slug=${String(item.slug)}）`)
  }
  return { count: data.length, data }
}

function findLocalSource(argv) {
  const candidates = argv.source ? [resolve(argv.source)] : [PREFERRED_SOURCE]
  for (const dir of candidates) {
    const paths = Object.fromEntries(DATASETS.map((d) => [d.key, join(dir, 'data', d.file)]))
    if (DATASETS.every((d) => existsSync(paths[d.key]))) return { kind: 'local', paths, label: basename(dir) }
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
  if (local) {
    const entries = await Promise.all(DATASETS.map(async (d) => [d.key, await readFile(local.paths[d.key], 'utf8')]))
    return { source: { kind: 'local', path: local.label }, raw: Object.fromEntries(entries) }
  }
  if (argv.online) {
    const base = argv.base
    const entries = await Promise.all(DATASETS.map(async (d) => [d.key, await fetchJson(`${base}/data/${d.file}`)]))
    return { source: { kind: 'online', url: base }, raw: Object.fromEntries(entries) }
  }
  throw new Error('未找到本地 ai_prompt_ppg 仓库。请用 --source 指定目录，或用 --online 从线上同步。')
}

async function main() {
  const argv = parseArgs(process.argv.slice(2))
  const { source, raw } = await loadRaw(argv)

  const validated = {}
  for (const dataset of DATASETS) {
    validated[dataset.key] = validateDataset(dataset.label, raw[dataset.key])
  }

  await mkdir(TARGET_DIR, { recursive: true })
  // 生成 .data.ts 模块而非 .json：数据量级下避免 tsc 对 JSON 导入做全量字面量类型推断。
  const dataModule = (dataset) => `// 由 scripts/sync-tool-welfare.mjs 自动生成，勿手改。
import type { RawToolWelfareItem } from '../catalog'
const data: RawToolWelfareItem[] = ${JSON.stringify(dataset)}
export default data
`
  for (const dataset of DATASETS) {
    await writeFile(join(TARGET_DIR, `${dataset.key}.data.ts`), dataModule(validated[dataset.key].data))
  }
  await writeFile(join(TARGET_DIR, 'manifest.json'), `${JSON.stringify({
    generatedAt: new Date().toISOString(),
    source,
    datasets: Object.fromEntries(DATASETS.map((d) => [d.key, { file: `${d.key}.data.ts`, count: validated[d.key].count }])),
  }, null, 2)}\n`)

  for (const dataset of DATASETS) {
    console.log(`[sync-tool-welfare][OK] ${dataset.label} ${validated[dataset.key].count} 条`)
  }
  console.log(`[sync-tool-welfare][OK] 来源: ${source.kind === 'local' ? source.path : source.url}`)
  console.log(`[sync-tool-welfare][OK] 输出: ${TARGET_DIR}`)
}

main().catch((error) => {
  console.error(`[sync-tool-welfare][FAIL] ${error.message}`)
  process.exit(1)
})
