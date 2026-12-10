import { describe, expect, it } from 'vitest'
import type { Backend } from '../hostClient'
import {
  buildComicImageGroups,
  buildComicTextGroups,
  getComicMissingKeyWarning,
  inferEngineFromImagePick,
  resolveComicDefaultPicks,
  STORYDIFFUSION_GROUP_ID,
} from './comicModels'

const SAMPLE_BACKENDS: Backend[] = [
  {
    id: 'b-text-nokey',
    name: '未填 Key 文字',
    kind: 'llm-text',
    text: { baseUrl: 'https://api.example.com/v1', model: 'gpt-4o', hasApiKey: false },
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
  },
  {
    id: 'b-text-ok',
    name: 'DeepSeek 文字',
    kind: 'llm-text',
    text: { baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat', models: ['deepseek-reasoner'], hasApiKey: true },
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
  },
  {
    id: 'b-img-ok',
    name: '云端生图',
    kind: 'llm-image',
    llm: { baseUrl: 'https://img.example.com/v1', model: 'gpt-image-1', hasApiKey: true },
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
  },
  {
    id: 'b-comfy',
    name: '本机 ComfyUI',
    kind: 'comfyui',
    comfyui: { server: 'http://127.0.0.1:8188', checkpoint: 'sdxl.safetensors' },
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
  },
]

describe('Comic Studio unified model pickers (Storybook parity)', () => {
  it('groups text backends and combines llm-image, comfyui, and StoryDiffusion into one image picker', () => {
    const textGroups = buildComicTextGroups(SAMPLE_BACKENDS)
    expect(textGroups).toHaveLength(2)
    expect(textGroups[1].models).toEqual(['deepseek-chat', 'deepseek-reasoner'])

    const imageGroups = buildComicImageGroups(SAMPLE_BACKENDS, 'RealVisXL')
    expect(imageGroups.map((g) => g.id)).toEqual(['b-img-ok', 'b-comfy', STORYDIFFUSION_GROUP_ID])
  })

  it('skips keyless direct backends when resolving defaults and infers engine from image pick', () => {
    const defaults = resolveComicDefaultPicks(SAMPLE_BACKENDS)
    expect(defaults.textPick).toBe('b-text-ok::deepseek-chat')
    expect(defaults.imagePick).toBe('b-comfy::sdxl.safetensors')
    expect(defaults.engine).toBe('comfyui')

    expect(inferEngineFromImagePick('b-img-ok::gpt-image-1', SAMPLE_BACKENDS)).toBe('online')
    expect(inferEngineFromImagePick(`${STORYDIFFUSION_GROUP_ID}::RealVisXL`, SAMPLE_BACKENDS)).toBe('storydiffusion')
  })

  it('surfaces explicit 401 warning when a keyless direct backend is picked', () => {
    const warn = getComicMissingKeyWarning(SAMPLE_BACKENDS, 'b-text-nokey::gpt-4o', 'b-comfy::sdxl.safetensors')
    expect(warn).toContain('未填写 API Key')
    expect(warn).toContain('401')
    expect(getComicMissingKeyWarning(SAMPLE_BACKENDS, 'b-text-ok::deepseek-chat', 'b-img-ok::gpt-image-1')).toBe('')
  })
})
