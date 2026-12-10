#!/usr/bin/env node
/**
 * 同步「提示词库」数据集到前端打包目录。
 *
 * 数据来源（二选一，均写入 src/client/app/promptLibrary/datasets/）：
 *   1. 本地 ai_prompt_ppg 仓库：  node scripts/sync-prompt-library.mjs --source <ai_prompt_ppg 仓库目录>
 *   2. 在线站点：                node scripts/sync-prompt-library.mjs --online [baseUrl]
 *
 * 无参数时依次尝试：环境变量 PAIPIANGE_PROMPT_SOURCE → 本仓库旁的
 * `../../go/ai_prompt_ppg` 常见路径。找不到或校验失败则报错退出，不写任何文件。
 *
 * 产出：
 *   - prompts.json      主数据集（提示词库静态站 data/prompts.json 原样压缩）
 *   - gpt-image-2.json  GPT-Image-2 案例集原样压缩
 *   - manifest.json     同步时间、来源、条数与分文件映射（前端据此展示数据来源）
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { dirname, basename, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { get } from 'node:https'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const TARGET_DIR = join(ROOT, 'src/client/app/promptLibrary/datasets')
const PREFERRED_SOURCE = process.env.PAIPIANGE_PROMPT_SOURCE ?? join(ROOT, '..', '..', 'go', 'ai_prompt_ppg')
const DEFAULT_ONLINE_BASE = 'https://paipiange.com'

function parseArgs(argv) {
  const args = { source: null, online: false, base: DEFAULT_ONLINE_BASE }
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--source') args.source = argv[++i]
    else if (argv[i] === '--online') {
      args.online = true
      if (argv[i + 1] && !argv[i + 1].startsWith('--')) args.base = argv[++i].replace(/\/+$/, '')
    }
    else if (argv[i] === '--help' || argv[i] === '-h') { printHelp(); process.exit(0) }
    else { console.error(`[sync-prompt-library] 未知参数: ${argv[i]}`); printHelp(); process.exit(1) }
  }
  return args
}

function printHelp() {
  console.log(`用法:
  node scripts/sync-prompt-library.mjs --source <ai_prompt_ppg 仓库目录>
  node scripts/sync-prompt-library.mjs --online [baseUrl，默认 ${DEFAULT_ONLINE_BASE}]
  node scripts/sync-prompt-library.mjs            # 尝试本地常见路径（含 PAIPIANGE_PROMPT_SOURCE）`)
}

/**
 * 校验数据集基本形状。返回 { count, data }；不合法抛错。
 */
function validateDataset(name, raw) {
  const data = JSON.parse(raw)
  if (!Array.isArray(data.items) || data.items.length === 0) {
    throw new Error(`${name} 缺少非空的 items 数组`)
  }
  for (const item of data.items) {
    if (typeof item.title !== 'string' || !item.title.trim()) throw new Error(`${name} 存在缺少 title 的记录（id=${String(item.id)}）`)
    if (!Array.isArray(item.prompts) || item.prompts.length === 0 || item.prompts.some((p) => typeof p !== 'string' || !p.trim())) {
      throw new Error(`${name} 存在缺少有效 prompts 的记录（id=${String(item.id)}）`)
    }
  }
  return { count: data.items.length, data }
}

function findLocalSource(argv) {
  const candidates = argv.source ? [resolve(argv.source)] : [PREFERRED_SOURCE]
  for (const dir of candidates) {
    const promptsPath = join(dir, 'data', 'prompts.json')
    const gptPath = join(dir, 'data', 'gpt-image-2.json')
    if (existsSync(promptsPath) && existsSync(gptPath)) return { kind: 'local', promptsPath, gptPath, label: basename(dir) }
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

async function loadDatasets(argv) {
  const local = findLocalSource(argv)
  if (local) {
    const [promptsRaw, gptRaw] = await Promise.all([readFile(local.promptsPath, 'utf8'), readFile(local.gptPath, 'utf8')])
    return { source: { kind: 'local', path: local.label }, promptsRaw, gptRaw }
  }
  if (argv.online) {
    const base = argv.base
    const [promptsRaw, gptRaw] = await Promise.all([
      fetchJson(`${base}/data/prompts.json`),
      fetchJson(`${base}/data/gpt-image-2.json`),
    ])
    return { source: { kind: 'online', url: base }, promptsRaw, gptRaw }
  }
  throw new Error('未找到本地 ai_prompt_ppg 仓库。请用 --source 指定目录，或用 --online 从线上同步。')
}

async function main() {
  const argv = parseArgs(process.argv.slice(2))
  const { source, promptsRaw, gptRaw } = await loadDatasets(argv)

  const prompts = validateDataset('prompts.json', promptsRaw)
  const gptImage2 = validateDataset('gpt-image-2.json', gptRaw)

  await mkdir(TARGET_DIR, { recursive: true })
  // 生成 .data.ts 模块而非 .json：数据量级下避免 tsc 对 JSON 导入做全量字面量类型推断。
  const dataModule = (dataset) => `// 由 scripts/sync-prompt-library.mjs 自动生成，勿手改。
import type { RawPromptDataset } from '../catalog'
const data: RawPromptDataset = ${JSON.stringify(dataset)}
export default data
`
  await writeFile(join(TARGET_DIR, 'prompts.data.ts'), dataModule(prompts.data))
  await writeFile(join(TARGET_DIR, 'gpt-image-2.data.ts'), dataModule(gptImage2.data))
  await writeFile(join(TARGET_DIR, 'manifest.json'), `${JSON.stringify({
    generatedAt: new Date().toISOString(),
    source,
    prompts: { file: 'prompts.data.ts', count: prompts.count },
    gptImage2: { file: 'gpt-image-2.data.ts', count: gptImage2.count },
  }, null, 2)}\n`)

  console.log(`[sync-prompt-library][OK] 提示词 ${prompts.count} 条、GPT-Image-2 案例 ${gptImage2.count} 条`)
  console.log(`[sync-prompt-library][OK] 来源: ${source.kind === 'local' ? source.path : source.url}`)
  console.log(`[sync-prompt-library][OK] 输出: ${TARGET_DIR}`)
}

main().catch((error) => {
  console.error(`[sync-prompt-library][FAIL] ${error.message}`)
  process.exit(1)
})