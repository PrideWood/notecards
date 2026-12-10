import assert from 'node:assert/strict'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { build } from 'esbuild'

async function loadModule(entry) {
  const { outputFiles } = await build({
    entryPoints: [entry],
    bundle: true,
    platform: 'node',
    external: ['electron', '@electron/remote'],
    format: 'esm',
    write: false,
  })
  return import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`)
}

const [{ splitPages: paginate }, { defaults, dimensions, loadSettings }, { filename, writeCards }] = await Promise.all([
  loadModule('src/pages.ts'),
  loadModule('src/settings.ts'),
  loadModule('src/export.ts'),
])

// Desktop integration exercises the real Obsidian YAML API.
const splitPages = source => paginate(source, yaml => (
  /^title: /mu.test(yaml) ? { title: 'fixture' } : null
))

test('fixture has three pages and preserves Markdown source for Obsidian', async () => {
  const note = await readFile(new URL('../fixtures/NoteCards 测试笔记.md', import.meta.url), 'utf8')
  const pages = splitPages(note)
  assert.equal(pages.length, 3)
  assert.match(pages[0], /把一条知识讲清楚/u)
  assert.doesNotMatch(pages[0], /tags:/u)
  assert.match(pages[0], /^&nbsp;$/mu)
  assert.match(pages[1], /A Setext heading\n----------------/u)
  assert.match(pages[1], /^---$/mu)
  assert.match(pages[1], /\| 02 \| Check the result \|/u)
  assert.match(pages[2], /!\[\[notecards-test.png\|400\]\]/u)
  assert.match(pages[2], /https:\/\//u)
})

test('supports BOM and CRLF and skips empty pages', () => {
  const source = '\ufeff---\r\ntitle: Card\r\n---\r\n\r\n---\r\n\r\nOne\r\n\r\n---\r\n---\r\n\r\nTwo\r\n\r\n ---  \r\n'
  assert.deepEqual(splitPages(source).map(page => page.trim()), ['One', 'Two'])
  assert.deepEqual(splitPages('---\n---\n\n---\n'), [])
  assert.deepEqual(splitPages('\n \n'), [])
  assert.deepEqual(splitPages('---\n\n# One\n\n---\n\n# Two').map(page => page.trim()), ['# One', '# Two'])
})

test('uses Markdown block context and only exact dash separators', () => {
  const first = 'Title\n---\n\n~~~\n---\n~~~\n\n    ---\n\n> ---\n\n- Item\n\n  ---\n\n<!--\n---\n-->\n\n***\n\n----'
  const pages = splitPages(first + '\n\n   ---\n\nAnother')
  assert.equal(pages.length, 2)
  assert.equal(pages[0].trim(), first)
  assert.equal(pages[1].trim(), 'Another')
})

test('a thematic break can follow a table or a fenced block', () => {
  assert.equal(splitPages('| A | B |\n| - | - |\n| One | Two |\n---\nNext').length, 2)
  assert.equal(splitPages('````md\n```\n---\n```\n````\n---\nNext').length, 2)
  assert.equal(splitPages('First\n\n```\n---\n').length, 1)
})

test('reference-style images retain their definitions on other pages', () => {
  const pages = splitPages('![Attachment][local]\n\n---\n\n[local]: example.png')
  assert.equal(pages.length, 2)
  assert.match(pages[0], /\[local\]: example\.png/u)
})

test('applies the default card size and validates persisted custom settings', () => {
  assert.deepEqual(dimensions(defaults), [1080, 1800])
  assert.equal(defaults.alignment, 'center')
  assert.equal(loadSettings(null).indentParagraphs, false)
  assert.equal(loadSettings({ indentParagraphs: true }).indentParagraphs, true)
  const custom = loadSettings({ size: 'custom', width: 20, height: 7000, padding: 500, font: 'unknown' })
  assert.deepEqual(dimensions(custom), [256, 4096])
  assert.equal(custom.padding, 127)
  assert.equal(custom.font, 'sans')
  assert.deepEqual(dimensions(loadSettings({ size: '16:9' })), [1920, 1080])
  assert.equal(loadSettings({ size: '16:9' }).size, 'custom')
  assert.equal(loadSettings({ size: '3:4' }).size, '3:4')
})

test('names exports deterministically and preserves existing files after a batch conflict', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'notecards-write-'))
  t.after(() => rm(folder, { recursive: true, force: true }))
  assert.equal(filename('你好 Note', 0, 4), '你好 Note-01.png')
  assert.equal(filename('a/b:*', 8, 105), 'a_b__-009.png')
  const first = 'Test-01.png'
  const second = 'Test-02.png'
  await writeFile(join(folder, second), 'existing')
  const cards = [first, second].map(name => ({ name, bytes: Buffer.from('new png') }))
  await assert.rejects(writeCards(folder, cards), /已有同名图片/u)
  assert.deepEqual(await readdir(folder), [second])
  assert.equal(await readFile(join(folder, second), 'utf8'), 'existing')
  await writeCards(folder, [cards[0]])
  assert.equal(await readFile(join(folder, first), 'utf8'), 'new png')
})
