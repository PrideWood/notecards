import { MarkdownView, Notice, Plugin } from 'obsidian'
import { ExportModal } from './modal'
import { CardSettings, loadSettings } from './settings'

export default class NoteCardsPlugin extends Plugin {
  private settings!: CardSettings
  private pendingSave = Promise.resolve()
  private modal?: ExportModal

  async onload(): Promise<void> {
    this.settings = loadSettings(await this.loadData())
    this.addCommand({
      id: 'export-note',
      name: '导出当前笔记为图片',
      checkCallback: checking => {
        const view = this.app.workspace.getActiveViewOfType(MarkdownView)
        if (!view?.file) return false
        if (!checking) void this.openExporter(view)
        return true
      },
    })
  }

  onunload(): void {
    this.modal?.close()
  }

  private async openExporter(view: MarkdownView): Promise<void> {
    const file = view.file
    if (!file) return
    try {
      const markdown = view.getMode() === 'source'
        ? view.editor.getValue()
        : await this.app.vault.cachedRead(file)
      this.modal?.close()
      this.modal = new ExportModal(this.app, file, markdown, { ...this.settings }, this.persistSettings)
      this.modal.open()
    } catch (error) {
      new Notice(`NoteCards 无法打开导出界面。${error instanceof Error ? error.message : String(error)}`)
    }
  }

  private persistSettings = (settings: CardSettings): void => {
    this.settings = settings
    this.pendingSave = this.pendingSave
      .then(() => this.saveData(settings))
      .catch(() => { new Notice('NoteCards 无法保存排版设置。') })
  }
}
