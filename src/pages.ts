import { fromMarkdown } from 'mdast-util-from-markdown'
import { gfmTableFromMarkdown } from 'mdast-util-gfm-table'
import { gfmTable } from 'micromark-extension-gfm-table'

export function splitPages(content: string, parseYaml: (yaml: string) => unknown): string[] {
  let source = content.replace(/^\uFEFF/u, '').replace(/\r\n?/gu, '\n')
  const opening = /^---[ \t]*\n/u.exec(source)
  if (opening) {
    const afterOpening = source.slice(opening[0].length)
    const closing = /^---[ \t]*$/mu.exec(afterOpening)
    if (closing && isPropertiesBlock(afterOpening.slice(0, closing.index), parseYaml)) {
      source = afterOpening.slice(closing.index + closing[0].length + 1)
    }
  }

  // Use CommonMark block positions only. Obsidian still renders the original Markdown.
  const root = fromMarkdown(source, {
    extensions: [gfmTable()],
    mdastExtensions: [gfmTableFromMarkdown()],
  })
  const definitions: string[] = []
  const pages: string[] = []
  let start = 0

  for (const node of root.children) {
    if (!node.position) continue
    const { start: first, end: last } = node.position
    const text = source.slice(first.offset, last.offset)
    if (node.type === 'definition') definitions.push(text)
    if (node.type !== 'thematicBreak' || text.trimEnd() !== '---') continue
    const page = source.slice(start, first.offset! - first.column + 1)
    if (page.trim()) pages.push(page)
    start = last.offset!
  }

  const tail = source.slice(start)
  if (tail.trim()) pages.push(tail)
  if (pages.length < 2 || !definitions.length) return pages

  // Reference-style links and images keep their note-wide definitions across page boundaries.
  const preamble = definitions.join('\n') + '\n\n'
  return pages.map(page => preamble + page)
}

function isPropertiesBlock(yaml: string, parseYaml: (yaml: string) => unknown): boolean {
  if (!yaml.trim()) return true
  try {
    const data = parseYaml(yaml)
    return data !== null && typeof data === 'object' && !Array.isArray(data)
  } catch {
    return false
  }
}
