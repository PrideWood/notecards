export const presets = {
  '3:4': [1080, 1440],
  '3:5': [1080, 1800],
  '1:1': [1080, 1080],
} as const

export const fonts = {
  sans: 'system-ui, "PingFang SC", "Microsoft YaHei", sans-serif',
  serif: 'Georgia, "Songti SC", "SimSun", serif',
  mono: 'ui-monospace, "PingFang SC", "Microsoft YaHei", monospace',
} as const

export const alignments = { top: 'flex-start', center: 'center', bottom: 'flex-end' } as const
export const cardThemes = { default: '默认', memo: '备忘录风格' } as const

export interface CardSettings {
  theme: keyof typeof cardThemes
  size: keyof typeof presets | 'custom'
  width: number
  height: number
  alignment: keyof typeof alignments
  font: keyof typeof fonts
  fontSize: number
  lineHeight: number
  padding: number
  background: string
  color: string
  showPageNumbers: boolean
  indentParagraphs: boolean
}

export const defaults: CardSettings = {
  theme: 'default',
  size: '3:5',
  width: 1080,
  height: 1800,
  alignment: 'center',
  font: 'sans',
  fontSize: 36,
  lineHeight: 1.6,
  padding: 90,
  background: '#ffffff',
  color: '#202124',
  showPageNumbers: false,
  indentParagraphs: false,
}

export function dimensions(settings: CardSettings): readonly [number, number] {
  return settings.size === 'custom' ? [settings.width, settings.height] : presets[settings.size]
}

export function maxPadding(settings: CardSettings): number {
  return Math.floor((Math.min(...dimensions(settings)) - 1) / 2)
}

export function numberInRange(value: unknown, fallback: number, min: number, max: number, step = 1): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return Math.min(max, Math.max(min, Number((Math.round(value / step) * step).toFixed(2))))
}

export function normalizeHexColor(value: unknown): string | undefined {
  if (typeof value !== 'string') return
  const match = /^#?([0-9a-f]{6})$/iu.exec(value.trim())
  return match ? `#${match[1].toLowerCase()}` : undefined
}

export function loadSettings(data: (Omit<Partial<CardSettings>, 'size'> & { size?: string }) | null): CardSettings {
  const { size, ...saved } = data ?? {}
  const settings = { ...defaults, ...saved }
  if (size === 'custom' || (size && Object.hasOwn(presets, size))) settings.size = size as CardSettings['size']
  if (size === '9:16' || size === '16:9') {
    const [width, height] = size === '9:16' ? [1080, 1920] : [1920, 1080]
    Object.assign(settings, { size: 'custom', width, height })
  }
  if (!Object.hasOwn(cardThemes, settings.theme)) settings.theme = defaults.theme
  if (!Object.hasOwn(fonts, settings.font)) settings.font = defaults.font
  if (!Object.hasOwn(alignments, settings.alignment)) settings.alignment = defaults.alignment
  settings.width = numberInRange(settings.width, defaults.width, 256, 4096)
  settings.height = numberInRange(settings.height, defaults.height, 256, 4096)
  settings.fontSize = numberInRange(settings.fontSize, defaults.fontSize, 12, 128)
  settings.lineHeight = numberInRange(settings.lineHeight, defaults.lineHeight, 1, 3, 0.1)
  settings.padding = numberInRange(settings.padding, defaults.padding, 0, maxPadding(settings))
  for (const key of ['background', 'color'] as const) {
    settings[key] = normalizeHexColor(settings[key]) ?? defaults[key]
  }
  settings.showPageNumbers = settings.showPageNumbers === true
  settings.indentParagraphs = settings.indentParagraphs === true
  return settings
}
