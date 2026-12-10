import { ArrowSquareOut, CloudArrowDown, GithubLogo, LockSimple, XLogo } from '@phosphor-icons/react'
import { useState } from 'react'
import { PageIntro, SectionHeading, type ToastState } from './primitives'
import { isSafeExternalUrl } from './toolWelfare/catalog'
import { githubProjects, githubProjectsMeta, type GithubProjectRecord } from './about/githubProjects.data'

const SITE_URL = 'https://paipiange.com'
const UNLOCK_CLICK_THRESHOLD = 10

export function isRestrictedQuarkRepo(project: Pick<GithubProjectRecord, 'name' | 'description' | 'nsfw'>): boolean {
  if (project.nsfw) return true
  if (project.name.toLowerCase() === 'av') return true
  return /wechat|微信/i.test(`${project.name} ${project.description}`)
}

const SCOPE_ITEMS = [
  {
    title: 'AI 图片提示词案例库',
    text: '整理人像、商业摄影、电商海报、插画、信息图表与角色设计等风格的真实提示词与生成效果，提供效果预览与一键复制。',
  },
  {
    title: '免费与开源工具',
    text: '精选跨平台、轻量化、无恶意绑定的优质开源软件与效率工具，提供客观用途说明、使用要点与官方原站直达。',
  },
  {
    title: 'AI 与网站增长教程',
    text: '涵盖 Generative Engine Optimization (GEO)、搜索引擎优化 (SEO) 和 AI 提示词编写实操指南，注重步骤可执行与事实可验证。',
  },
  {
    title: '精选资源分享',
    text: '收录并维护具有长期参考价值的高质量公开资源。',
  },
]

const SOURCE_NOTES = [
  '提示词与示例图：源于开源社区优质案例整理与实际生成验证，每个案例均保留原始模型标记及提示词正文。',
  'GPT-Image-2 专题：案例数据整理自 freestylefly/awesome-gpt-image-2，并保留原作者与来源链接；上游项目的 MIT License 不代表其中所有第三方社区素材均已获得商业使用授权。',
  '软件推荐：均基于官方开源代码仓库（如 GitHub）或官方发布站点，严格核对开源许可协议，不托管未授权的二进制修改包。',
  '教程文章：由编辑团队依据官方规范文档（如 Google 搜索中心、Schema.org、LLM 平台规范）实测撰写，清晰标注意见与事实边界。',
]

const REVIEW_PRINCIPLES = [
  '真实与验证：拒绝编造虚假参数、虚假评测或未经验证的捷径结论。',
  '持续核验：定期复查失效工具、更新教程内容，并在页面保留真实的最后审校日期。',
  '极简安全：所有推荐工具均指向官方仓库与可信下载渠道，不夹带商业推广弹窗与灰色插件。',
]

const DISCLAIMERS = [
  '本站收录的 AI 提示词效果受各大模型版本更迭与参数调整影响，生成结果仅供学习与灵感启发。',
  '软件与工具内容仅供参考，安装与运行请遵守各软件的原生开源许可协议，并在受信环境中测试；对于使用第三方工具产生的系统或数据问题，本站不承担担保责任。',
  '本站涉及的法律、健康、安全防护等信息仅作为技术与资料检索参考，不构成任何专业法律、医疗或安全合规意见。如遇专业场景请咨询持证专业人士。',
]

export function AboutPage({ onToast }: {
  onToast: (message: string, tone?: ToastState['tone']) => void
}) {
  const [unlockClicks, setUnlockClicks] = useState<Record<string, number>>({})

  const openExternal = (url: string) => {
    if (!isSafeExternalUrl(url)) {
      onToast('链接不可用', 'warning')
      return
    }
    window.open(url.trim(), '_blank', 'noopener')
  }

  const handleLockedClick = (projectName: string) => {
    const next = (unlockClicks[projectName] ?? 0) + 1
    setUnlockClicks((prev) => ({ ...prev, [projectName]: next }))
    if (next === UNLOCK_CLICK_THRESHOLD) {
      onToast(`已解锁 ${projectName} 夸克网盘下载链接`, 'success')
    }
  }

  return (
    <div className="pa-page">
      <PageIntro
        title="关于"
        description={
          <>
            关于拍片哥AI：站点定位、内容来源与责任声明。工作台的提示词库、工具羊毛等数据均同步自{' '}
            <button type="button" className="pa-about-inline-link" onClick={() => openExternal(SITE_URL)}>
              paipiange.com
            </button>
            。
          </>
        }
      />

      <section className="pa-panel pa-about-panel">
        <p className="pa-about-lede">
          拍片哥AI（
          <button type="button" className="pa-about-inline-link" onClick={() => openExternal(SITE_URL)}>
            paipiange.com
          </button>
          ）是一个专注于 AI 视觉创作与实用技术资源的精选站点。我们致力于提供高质量的 AI 图片提示词案例、免费开源工具推荐、GEO 与 SEO 实操教程，以及经过整理的优质数字资源，帮助创作者、开发者与数字化工作者提升创作灵感与工作效率。
        </p>
      </section>

      <section className="pa-panel pa-about-panel">
        <SectionHeading title="主要内容范围" />
        <div className="pa-about-scope">
          {SCOPE_ITEMS.map((item) => (
            <div key={item.title} className="pa-about-scope__item">
              <strong>{item.title}</strong>
              <span>{item.text}</span>
            </div>
          ))}
        </div>
      </section>

      <section className="pa-panel pa-about-panel">
        <SectionHeading title="关于作者" />
        <p className="pa-about-text">
          “拍片哥”是本站创作者的公开网络昵称，GitHub 账号为 paipiange。“拍片哥AI”则是其内容与工具网站的名称，两者相互印证、明确区分。
        </p>
        <p className="pa-about-text">
          作者关注 Go 开发、AI 图像创作与实用开源工具，代表开源项目包括
          <button type="button" className="pa-about-inline-link" onClick={() => openExternal(`${SITE_URL}/nvzhuang_detail.html`)}>拍片哥女装（nvzhuang）</button>
          与
          <button type="button" className="pa-about-inline-link" onClick={() => openExternal('https://github.com/paipiange/ai-pose-gallery-zh')}>AI 姿势参考图库（ai-pose-gallery-zh）</button>
          。了解完整的作者介绍、项目细节与常见问题解答，请访问作者专属主页。
        </p>
        <div className="pa-about-actions">
          <button type="button" className="pa-secondary-button" onClick={() => openExternal(`${SITE_URL}/about/paipiange/`)}>
            <ArrowSquareOut aria-hidden="true" size={16} />了解作者
          </button>
        </div>
      </section>

      <section className="pa-panel pa-about-panel">
        <SectionHeading title="开源项目（GitHub）" />
        <p className="pa-about-text">
          以下为作者 GitHub（paipiange）公开仓库按 Star 数排序的前 {githubProjects.length} 项，数据由 GitHub CLI 同步于 {githubProjectsMeta.generatedAt}。有站内页的仓库优先跳{' '}
          <button type="button" className="pa-about-inline-link" onClick={() => openExternal(SITE_URL)}>
            paipiange.com
          </button>
          ，其余直达 GitHub。
        </p>
        <ol className="pa-about-repos">
          {githubProjects.map((project, index) => {
            const restricted = isRestrictedQuarkRepo(project)
            const clicks = unlockClicks[project.name] ?? 0
            const unlocked = !restricted || clicks >= UNLOCK_CLICK_THRESHOLD
            return (
              <li key={project.name}>
                <div className="pa-about-repos__head">
                  <span className="pa-about-repos__rank">{index + 1}</span>
                  <button
                    type="button"
                    className="pa-about-repos__name"
                    onClick={() => openExternal(project.siteUrl ?? project.url)}
                  >
                    {project.name}
                  </button>
                  <span className="pa-about-repos__badges">
                    <span className="pa-about-repos__badge pa-about-repos__badge--stars">★ {project.stars}</span>
                    {project.language && <span className="pa-about-repos__badge">{project.language}</span>}
                    {project.isFork && <span className="pa-about-repos__badge">fork</span>}
                    {project.nsfw && <span className="pa-about-repos__badge pa-about-repos__badge--nsfw">18+</span>}
                  </span>
                </div>
                {project.description && <span className="pa-about-repos__desc">{project.description}</span>}
                {project.quarkUrl && (
                  <div className="pa-about-repos__foot">
                    {unlocked ? (
                      <button
                        type="button"
                        className="pa-about-repos__drive-btn"
                        data-unlocked={restricted ? 'true' : undefined}
                        onClick={() => openExternal(project.quarkUrl!)}
                      >
                        <CloudArrowDown aria-hidden="true" size={16} />
                        <span>夸克网盘下载</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="pa-about-repos__drive-btn pa-about-repos__drive-btn--locked"
                        onClick={() => handleLockedClick(project.name)}
                      >
                        <LockSimple aria-hidden="true" size={15} />
                        <span>我有但是不能给你</span>
                      </button>
                    )}
                  </div>
                )}
              </li>
            )
          })}
        </ol>
      </section>

      <section className="pa-panel pa-about-panel">
        <SectionHeading title="内容来源与整理说明" />
        <ul className="pa-about-list">
          {SOURCE_NOTES.map((note) => <li key={note}>{note}</li>)}
        </ul>
      </section>

      <section className="pa-panel pa-about-panel">
        <SectionHeading title="内容审校与更新原则" />
        <ul className="pa-about-list">
          {REVIEW_PRINCIPLES.map((principle) => <li key={principle}>{principle}</li>)}
        </ul>
      </section>

      <section className="pa-panel pa-about-panel">
        <SectionHeading title="错误更正与反馈方式" />
        <p className="pa-about-text">
          如果您在浏览过程中发现提示词失效、软件版本变动、链接失效或有任何版权更正需求，欢迎通过下方公开渠道与我们联系。编辑团队将在核实后及时修正数据并重新发布。
        </p>
        <h4 className="pa-about-subheading">官方公开渠道</h4>
        <div className="pa-about-actions">
          <button type="button" className="pa-secondary-button" onClick={() => openExternal('https://x.com/paipiange')}>
            <XLogo aria-hidden="true" size={16} />X (Twitter)
          </button>
          <button type="button" className="pa-secondary-button" onClick={() => openExternal('https://github.com/paipiange')}>
            <GithubLogo aria-hidden="true" size={16} />GitHub
          </button>
        </div>
      </section>

      <section className="pa-panel pa-about-panel">
        <SectionHeading title="免责声明" />
        <ul className="pa-about-list pa-about-list--muted">
          {DISCLAIMERS.map((item) => <li key={item}>{item}</li>)}
        </ul>
      </section>

      <section className="pa-panel pa-about-panel">
        <div className="pa-about-actions pa-about-actions--foot">
          <button type="button" className="pa-primary-button" onClick={() => openExternal(`${SITE_URL}/about/`)}>
            <ArrowSquareOut aria-hidden="true" size={16} />查看原文
          </button>
        </div>
      </section>
    </div>
  )
}
