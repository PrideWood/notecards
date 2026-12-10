import { open, unlink } from 'node:fs/promises'
import { join } from 'node:path'

type DirectoryDialog = {
  showOpenDialog(options: {
    title: string
    properties: string[]
  }): Promise<{ canceled: boolean; filePaths: string[] }>
}

export async function pickDirectory(): Promise<string | null> {
  // Obsidian Desktop supplies Electron's remote bridge for native dialogs.
  const electron = require('electron') as { remote?: { dialog: DirectoryDialog } }
  const remote = electron.remote ?? (require('@electron/remote') as { dialog: DirectoryDialog })
  const result = await remote.dialog.showOpenDialog({
    title: '选择 NoteCards 导出目录',
    properties: ['openDirectory', 'createDirectory', 'dontAddToRecent'],
  })
  return result.canceled ? null : result.filePaths[0] ?? null
}

export function filename(basename: string, page: number, total: number): string {
  const safeName = Array.from(basename.replace(/[<>:"/\\|?*\u0000-\u001f]/gu, '_')
    .replace(/^[ .]+|[ .]+$/gu, '')).slice(0, 56).join('') || 'NoteCards'
  const number = String(page + 1).padStart(Math.max(2, String(total).length), '0')
  return `${safeName}-${number}.png`
}

export async function writeCards(directory: string, cards: { name: string; bytes: Uint8Array }[]): Promise<void> {
  const created: string[] = []
  try {
    for (const { name, bytes } of cards) {
      const path = join(directory, name)
      const file = await open(path, 'wx')
      created.push(path)
      try {
        await file.writeFile(bytes)
      } finally {
        await file.close()
      }
    }
  } catch (error) {
    const cleanup = await Promise.allSettled(created.map(path => unlink(path)))
    if (cleanup.some(result => result.status === 'rejected')) {
      throw new Error('导出失败，且部分已写入的文件无法清理。请检查导出目录。')
    }
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      throw new Error('导出目录中已有同名图片。请选择其他目录，或先移走同名文件。')
    }
    throw error
  }
}
