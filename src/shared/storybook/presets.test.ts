import { describe, expect, it } from 'vitest'
import { defaultStorybookSettings, storybookAgeBands, storybookPageCounts, storybookStyles, storybookThemes } from './presets'
import { validateStorybookSettings } from './validation'

describe('storybook presets', () => {
  it('keeps six manifest IDs and a custom theme, without screenshot resources', () => {
    expect(storybookThemes.map((theme) => theme.id)).toEqual([
      'magical-forest', 'star-adventure', 'dinosaur-world', 'princess-castle',
      'ocean-adventure', 'kindergarten-diary', 'custom',
    ])
    expect(JSON.stringify(storybookThemes)).not.toMatch(/\.png|cover|screenshot/)
  })

  it('provides valid draft defaults without requiring configured models', () => {
    expect(defaultStorybookSettings).toMatchObject({ ageBand: '3-6', style: 'watercolor', requestedPages: 6, textModel: '', imageModel: '' })
    expect(storybookPageCounts).toEqual([4, 6, 8, 12, 16, 20])
    expect(storybookAgeBands.some((age) => age.id === '3-6')).toBe(true)
    expect(storybookStyles.some((style) => style.id === 'watercolor')).toBe(true)
    expect(validateStorybookSettings(defaultStorybookSettings)).toEqual(defaultStorybookSettings)
  })
})
