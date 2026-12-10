import { App, Modal, Notice, parseYaml, setIcon, Setting, TFile } from 'obsidian'
import { filename, pickDirectory, writeCards } from './export'
import { splitPages } from './pages'
import { renderCard, RenderedCard } from './render'
import { cardThemes, CardSettings, dimensions, maxPadding, normalizeHexColor, numberInRange, presets } from './settings'

type NumericField = 'width' | 'height' | 'fontSize' | 'lineHeight' | 'padding'

export class ExportModal extends Modal {
  private readonly pages: string[]
  private index = 0
  private revision = 0
  private preview?: RenderedCard
  private previewUrl?: string
  private refreshTimer?: ReturnType<typeof setTimeout>
  private busy = false
  private closed = false
  private stage!: HTMLElement
  private image!: HTMLImageElement
  private pageLabel!: HTMLElement
  private status!: HTMLElement
  private previous!: HTMLButtonElement
  private next!: HTMLButtonElement
  private single!: HTMLButtonElement
  private all!: HTMLButtonElement
  private controls!: HTMLFieldSetElement
  private customSize!: HTMLElement
  private paddingInput!: HTMLInputElement

  constructor(
    app: App,
    private readonly file: TFile,
    markdown: string,
    private readonly settings: CardSettings,
    private readonly save: (settings: CardSettings) => void,
  ) {
    super(app)
    this.pages = splitPages(markdown, parseYaml)
  }

  open(): void {
    // Make the title the first focus target during Obsidian's modal opening.
    this.titleEl.tabIndex = 0
    super.open()
    this.titleEl.tabIndex = -1
    this.titleEl.focus({ preventScroll: true })
  }

  onOpen(): void {
    this.modalEl.addClass('notecards-modal')
    this.setTitle('NoteCards · 导出图片')
    const grid = this.contentEl.createDiv('notecards-grid')
    const previewArea = grid.createDiv('notecards-preview')
    this.previous = this.addPageEdge(previewArea, -1)
    this.image = previewArea.createEl('img', { cls: 'notecards-preview-image' })
    this.image.hidden = true
    this.next = this.addPageEdge(previewArea, 1)
    const previewInfo = grid.createDiv('notecards-preview-info')
    this.status = previewInfo.createDiv('notecards-status')
    this.status.setAttribute('aria-live', 'polite')
    this.pageLabel = previewInfo.createSpan('notecards-page-position')
    this.pageLabel.setAttribute('aria-live', 'polite')

    const settingsScroll = grid.createDiv('notecards-settings-scroll')
    settingsScroll.addEventListener('focusin', event => {
      const control = event.target as HTMLElement
      control.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    })
    this.controls = settingsScroll.createEl('fieldset', { cls: 'notecards-controls' })
    this.buildControls()
    const actions = grid.createDiv('notecards-actions')
    this.single = actions.createEl('button', { text: '导出当前页' })
    this.all = actions.createEl('button', { text: '导出全部', cls: 'mod-cta' })
    this.single.onclick = () => void this.exportCards([this.index])
    this.all.onclick = () => void this.exportCards(this.pages.map((_, index) => index))
    this.stage = this.contentEl.createDiv('notecards-stage')
    this.stage.setAttribute('aria-hidden', 'true')
    this.stage.inert = true
    this.schedulePreview()
  }

  onClose(): void {
    this.closed = true
    clearTimeout(this.refreshTimer)
    this.clearImage()
    this.contentEl.empty()
  }

  private addPageEdge(parent: HTMLElement, direction: -1 | 1): HTMLButtonElement {
    const label = direction < 0 ? '上一页' : '下一页'
    const edge = parent.createEl('button', {
      cls: `notecards-page-edge ${direction < 0 ? 'is-previous' : 'is-next'}`,
    })
    edge.createSpan({ cls: 'notecards-page-edge-label', text: label })
    const icon = edge.createSpan({ cls: 'notecards-page-arrow', attr: { 'aria-hidden': 'true' } })
    setIcon(icon, direction < 0 ? 'chevron-left' : 'chevron-right')
    edge.onclick = () => this.goTo(this.index + direction)
    return edge
  }

  private buildControls(): void {
    new Setting(this.controls).setName('图片比例').addDropdown(dropdown => {
      dropdown.selectEl.setAttribute('aria-label', '图片比例')
      for (const [name, [width, height]] of Object.entries(presets)) {
        dropdown.addOption(name, `${name} · ${width} × ${height}`)
      }
      dropdown.addOption('custom', '自定义')
      dropdown.setValue(this.settings.size).onChange(value => {
        this.settings.size = value as CardSettings['size']
        this.syncSizeControls()
        this.changed()
      })
    })
    this.customSize = this.controls.createDiv()
    this.addNumber(this.customSize, '宽度（px）', 'width', 256, 4096)
    this.addNumber(this.customSize, '高度（px）', 'height', 256, 4096)
    this.addChoice('卡片主题', 'theme', cardThemes)
    this.addChoice('垂直对齐', 'alignment', { top: '顶部', center: '居中', bottom: '底部' })
    this.addChoice('字体', 'font', { sans: '无衬线', serif: '衬线', mono: '等宽' })
    this.addNumber(this.controls, '字号（px）', 'fontSize', 12, 128)
    this.addNumber(this.controls, '行高', 'lineHeight', 1, 3, 0.1)
    this.paddingInput = this.addNumber(this.controls, '边距（px）', 'padding', 0, maxPadding(this.settings))
    this.addColor('背景颜色', 'background')
    this.addColor('文字颜色', 'color')
    new Setting(this.controls).setName('显示页码').addToggle(toggle => {
      toggle.setValue(this.settings.showPageNumbers).setTooltip('显示页码').onChange(value => {
        this.settings.showPageNumbers = value
        this.changed()
      })
    })
    new Setting(this.controls).setName('中文首行缩进').addToggle(toggle => {
      toggle.setValue(this.settings.indentParagraphs).setTooltip('中文首行缩进').onChange(value => {
        this.settings.indentParagraphs = value
        this.changed()
      })
    })
    this.syncSizeControls()
  }

  private addColor(label: string, key: 'background' | 'color'): void {
    const row = new Setting(this.controls).setName(label)
    const picker = row.controlEl.createEl('input', {
      type: 'color', cls: 'notecards-swatch', attr: { 'aria-label': label },
    })
    const hex = row.controlEl.createEl('input', {
      type: 'text',
      cls: 'notecards-hex',
      attr: {
        'aria-label': `${label}十六进制色号`,
        title: '输入 6 位十六进制色号，可含 #',
        placeholder: '#RRGGBB',
        autocomplete: 'off',
        spellcheck: 'false',
      },
    })
    const sync = () => {
      picker.value = this.settings[key]
      hex.value = this.settings[key]
      hex.removeAttribute('aria-invalid')
    }
    const apply = (value: string) => {
      if (value === this.settings[key]) return
      this.settings[key] = value
      this.changed()
    }
    picker.oninput = () => {
      apply(picker.value)
      sync()
    }
    hex.oninput = () => {
      const value = normalizeHexColor(hex.value)
      if (!value) {
        hex.setAttribute('aria-invalid', 'true')
        return
      }
      hex.removeAttribute('aria-invalid')
      picker.value = value
      apply(value)
    }
    hex.onblur = sync
    sync()
  }

  private addChoice<K extends 'alignment' | 'font' | 'theme'>(
    label: string, key: K, options: Record<CardSettings[K], string>,
  ): void {
    new Setting(this.controls).setName(label).addDropdown(dropdown => {
      dropdown.selectEl.setAttribute('aria-label', label)
      dropdown.addOptions(options).setValue(this.settings[key]).onChange(value => {
        this.settings[key] = value as CardSettings[K]
        this.changed()
      })
    })
  }

  private addNumber(
    parent: HTMLElement, label: string, key: NumericField, min: number, max: number, step = 1,
  ): HTMLInputElement {
    const row = new Setting(parent).setName(label)
    const input = row.controlEl.createEl('input', { type: 'number', cls: 'notecards-number' })
    input.setAttribute('aria-label', label)
    input.min = String(min)
    input.max = String(max)
    input.step = String(step)
    input.value = String(this.settings[key])
    const apply = (commit: boolean) => {
      const value = numberInRange(input.valueAsNumber, this.settings[key], min, Number(input.max), step)
      if (commit) input.value = String(value)
      if (value === this.settings[key]) return
      this.settings[key] = value
      if (key === 'width' || key === 'height') this.syncSizeControls()
      this.changed()
    }
    input.oninput = () => {
      if (input.validity.valid && input.value !== '') apply(false)
    }
    input.onchange = () => apply(true)
    return input
  }

  private syncSizeControls(): void {
    this.customSize.hidden = this.settings.size !== 'custom'
    const limit = maxPadding(this.settings)
    this.settings.padding = Math.min(this.settings.padding, limit)
    this.paddingInput.max = String(limit)
    this.paddingInput.value = String(this.settings.padding)
  }

  private changed(): void {
    this.save({ ...this.settings })
    this.schedulePreview(160)
  }

  private goTo(index: number): void {
    if (this.busy || index < 0 || index >= this.pages.length) return
    this.index = index
    this.schedulePreview()
  }

  private clearImage(): void {
    if (this.previewUrl) URL.revokeObjectURL(this.previewUrl)
    this.previewUrl = undefined
    this.image.removeAttribute('src')
    this.image.hidden = true
  }

  private message(text: string, warning = false): void {
    this.status.setText(text)
    this.status.toggleClass('is-warning', warning)
  }

  private updateButtons(): void {
    this.controls.disabled = this.busy
    this.controls.inert = this.busy
    this.previous.disabled = this.busy || this.index === 0
    this.next.disabled = this.busy || this.index >= this.pages.length - 1
    this.single.disabled = this.busy || !this.preview || this.preview.overflow
    this.all.disabled = this.busy || !this.preview || this.preview.overflow
  }

  private schedulePreview(delay = 0): void {
    clearTimeout(this.refreshTimer)
    const revision = ++this.revision
    this.preview = undefined
    this.clearImage()
    this.pageLabel.setText(this.pages.length ? `${this.index + 1} / ${this.pages.length}` : '0 / 0')
    this.updateButtons()
    if (!this.pages.length) {
      this.message('当前笔记没有可导出的正文。')
      return
    }
    this.message('正在生成预览…')
    this.refreshTimer = setTimeout(() => void this.refreshPreview(revision), delay)
  }

  private async render(index: number): Promise<RenderedCard> {
    const pageNumber = this.settings.showPageNumbers ? `（${index + 1}/${this.pages.length}）` : undefined
    return renderCard(this.app, this.stage, this.pages[index], this.file.path, { ...this.settings }, pageNumber)
  }

  private async refreshPreview(revision: number): Promise<void> {
    try {
      const card = await this.render(this.index)
      if (this.closed || revision !== this.revision) return
      this.preview = card
      this.previewUrl = URL.createObjectURL(card.png)
      this.image.src = this.previewUrl
      this.image.alt = `${this.file.basename} · 第 ${this.index + 1} 页`
      this.image.hidden = false
      const [width, height] = dimensions(this.settings)
      this.message(card.overflow
        ? '内容超出图片范围。请调整排版或回到笔记增加分页。此页无法导出。'
        : `${width} × ${height} px`, card.overflow)
    } catch (error) {
      if (this.closed || revision !== this.revision) return
      this.message(`预览失败。${error instanceof Error ? error.message : String(error)}`, true)
    }
    this.updateButtons()
  }

  private async exportCards(indices: number[]): Promise<void> {
    const current = this.preview
    if (this.closed || this.busy || !current || current.overflow) return
    this.busy = true
    this.updateButtons()
    let exported = false
    try {
      const directory = await pickDirectory()
      if (!directory || this.closed) return
      const files = []
      for (const index of indices) {
        this.message(`正在检查第 ${index + 1} 页…`)
        let card: RenderedCard
        try {
          card = index === this.index ? current : await this.render(index)
        } catch (error) {
          throw new Error(`第 ${index + 1} 页生成失败。${error instanceof Error ? error.message : String(error)}`)
        }
        if (this.closed) return
        if (card.overflow) throw new Error(`第 ${index + 1} 页内容溢出，请先调整排版或分页。`)
        files.push({
          name: filename(this.file.basename, index, this.pages.length),
          bytes: new Uint8Array(await card.png.arrayBuffer()),
        })
      }
      if (this.closed) return
      await writeCards(directory, files)
      exported = true
      new Notice(`NoteCards 已导出 ${files.length} 张 PNG。`)
    } catch (error) {
      if (!this.closed) this.message(`导出失败。${error instanceof Error ? error.message : String(error)}`, true)
    } finally {
      if (!this.closed) {
        this.busy = false
        this.updateButtons()
        if (exported) {
          const [width, height] = dimensions(this.settings)
          this.message(`已导出 ${indices.length} 张 PNG · ${width} × ${height} px`)
        }
      }
    }
  }
}
