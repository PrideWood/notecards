import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdir, mkdtemp, readFile, readdir, realpath, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

// Run against a separately launched Obsidian with a disposable profile and vault.
const testDir = await realpath(process.argv[2])
const vaultPath = await realpath(join(testDir, 'vault'))
const port = Number(process.argv[3] ?? 9519)
const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
const target = targets.find(page => page.type === 'page' && page.url === 'app://obsidian.md/index.html')
assert.ok(target, 'Expected an Obsidian note window.')
const socket = new WebSocket(target.webSocketDebuggerUrl)
await new Promise((resolve, reject) => {
  socket.addEventListener('open', resolve, { once: true })
  socket.addEventListener('error', reject, { once: true })
})
let id = 0
const pending = new Map()
socket.addEventListener('message', ({ data }) => {
  const packet = JSON.parse(data)
  if (!pending.has(packet.id)) return
  const { resolve, reject } = pending.get(packet.id)
  pending.delete(packet.id)
  if (packet.error) reject(new Error(JSON.stringify(packet.error)))
  else resolve(packet.result)
})
function cdp(method, params = {}) {
  return new Promise((resolve, reject) => {
    pending.set(++id, { resolve, reject })
    socket.send(JSON.stringify({ id, method, params }))
  })
}
async function evaluate(expression) {
  const result = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text)
  return result.result.value
}
async function waitFor(expression) {
  for (let attempt = 0; attempt < 130; attempt += 1) {
    const value = await evaluate(expression)
    if (value) return value
    await delay(150)
  }
  throw new Error('Timed out: ' + expression + ' / ' + await evaluate('document.querySelector(".notecards-status")?.textContent'))
}
const ready = 'document.querySelector(".notecards-preview img")?.complete && document.querySelector(".notecards-preview img").naturalWidth'
const fixture = 'NoteCards 测试笔记.md'
const reference = await readFile(new URL('../fixtures/NoteCards 测试笔记.md', import.meta.url), 'utf8')
const attachment = await readFile(new URL('../fixtures/notecards-test.png', import.meta.url))
let imageRequests = 0
const server = createServer((req, res) => {
  imageRequests += 1
  res.writeHead(200, { 'Content-Type': 'image/png' })
  res.end(attachment)
})
let pickerMocked = false
try {
  const actualVault = await evaluate('window.app?.vault.adapter.getBasePath()')
  assert.ok(actualVault, 'Expected a loaded vault.')
  assert.equal(await realpath(actualVault), vaultPath)
  await mkdir(join(testDir, 'artifacts'), { recursive: true })
  const output = await mkdtemp(join(testDir, 'export-'))
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const markdown = reference.replace(/https:\/\/[^)]+/u, `http://127.0.0.1:${server.address().port}/card.png`)
    + '\n\n---\n\nPreview layout probe 预览'
  const command = 'notecards:export-note'
  await evaluate(`(async () => {
    if (!app.plugins.isEnabled()) await app.plugins.setEnable(true);
    await app.plugins.disablePlugin('notecards');
    const dataPath = ".obsidian/plugins/notecards/data.json";
    if (await app.vault.adapter.exists(dataPath)) await app.vault.adapter.remove(dataPath);
    await app.plugins.loadPlugin('notecards');
    if (!app.plugins.plugins.notecards) throw new Error('NoteCards did not load.');
    const vm = app.workspace.getLeaf(false);
    await vm.setViewState({ type: 'markdown', state: { file: ${JSON.stringify(fixture)}, mode: 'source' }, active: true });
    vm.view.editor.setValue(${JSON.stringify(markdown)});
    return app.commands.executeCommandById(${JSON.stringify(command)});
  })()`)
  await waitFor(ready)
  const pagePosition = 'document.querySelector(".notecards-page-position").textContent'
  function choose(label, value) {
    return evaluate(`(() => {
      const select = document.querySelector('select[aria-label="${label}"]');
      select.value = ${JSON.stringify(value)};
      select.dispatchEvent(new Event("change", { bubbles: true }));
    })()`)
  }
  assert.deepEqual(await evaluate(`(() => {
    const select = document.querySelector('select[aria-label="卡片主题"]');
    return [select.value, Array.from(select.options, option => option.text)];
  })()`), ['default', ['默认', '备忘录风格']])
  assert.equal(await evaluate(pagePosition), '1 / 4')
  assert.equal(await evaluate('document.querySelector(".notecards-status").textContent'), '1080 × 1800 px')
  assert.deepEqual(await evaluate(`(() => {
    const select = document.querySelector('select[aria-label="图片比例"]');
    return [select.value, Array.from(select.options, option => option.value)];
  })()`), ['3:5', ['3:4', '3:5', '1:1', 'custom']])
  assert.equal(await evaluate('document.querySelector(".notecards-preview-image").naturalHeight'), 1800)
  assert.equal(await evaluate('document.querySelector(".notecards-page-edge.is-previous").disabled'), true)
  assert.equal(await evaluate('document.activeElement === document.querySelector(".notecards-modal .modal-title")'), true)
  const hotZone = await evaluate(`(() => {
    const next = document.querySelector(".notecards-page-edge.is-next");
    const box = next.getBoundingClientRect();
    return { x: box.x + box.width / 2, y: box.y + box.height / 2, title: next.title, label: next.textContent };
  })()`)
  assert.equal(hotZone.title, '')
  assert.equal(hotZone.label, '下一页')
  await evaluate(`(() => {
    const style = document.createElement("style");
    style.id = "test-theme-page-buttons";
    style.textContent = "body button:hover, body button:active { background: #2999d9 !important; color: white !important; border: 2px solid blue !important; box-shadow: 0 0 8px blue !important; }";
    document.head.append(style);
  })()`)
  await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: hotZone.x, y: hotZone.y })
  await delay(850)
  assert.equal(await evaluate(`Array.from(document.querySelectorAll(".tooltip")).some(el => el.textContent === "下一页")`), false)
  await cdp('DOM.enable')
  await cdp('CSS.enable')
  const { root } = await cdp('DOM.getDocument')
  const { nodeId: nextEdgeId } = await cdp('DOM.querySelector', {
    nodeId: root.nodeId, selector: '.notecards-page-edge.is-next',
  })
  await cdp('CSS.forcePseudoState', { nodeId: nextEdgeId, forcedPseudoClasses: ['hover'] })
  const hoverStyle = await evaluate(`(() => {
    const edge = document.querySelector(".notecards-page-edge.is-next");
    const style = getComputedStyle(edge);
    return { fill: style.backgroundColor, ink: style.color,
      border: style.borderTopWidth, shadow: style.boxShadow };
  })()`)
  assert.deepEqual(hoverStyle, { fill: 'rgba(128, 128, 128, 0.13)',
    ink: 'rgb(80, 80, 80)', border: '0px', shadow: 'none' })
  const hoverScreen = await cdp('Page.captureScreenshot')
  await writeFile(join(testDir, 'artifacts', 'neutral-hover.png'), Buffer.from(hoverScreen.data, 'base64'))
  await cdp('CSS.forcePseudoState', { nodeId: nextEdgeId, forcedPseudoClasses: [] })
  await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 0, y: 0 })
  await evaluate('document.querySelector("#test-theme-page-buttons").remove()')
  const ratioSelector = '.notecards-controls select:not(.is-measuring)'
  const ratioFocused = `document.activeElement === document.querySelector(${JSON.stringify(ratioSelector)})`
  assert.ok(await evaluate(`(() => {
    const settings = document.querySelector(".notecards-settings-scroll");
    settings.style.maxHeight = "260px";
    settings.scrollTop = 14;
    return settings.scrollTop;
  })()`) > 0)
  for (let i = 0; i < 5 && !(await evaluate(ratioFocused)); i += 1) {
    const tab = { key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 }
    await cdp('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...tab })
    await cdp('Input.dispatchKeyEvent', { type: 'keyUp', ...tab })
  }
  assert.equal(await evaluate(ratioFocused), true)
  const focusGeometry = await evaluate(`(() => {
    const ratio = document.activeElement;
    const scroll = ratio.closest(".notecards-settings-scroll");
    const rect = ratio.getBoundingClientRect();
    const bounds = scroll.getBoundingClientRect();
    const style = getComputedStyle(ratio);
    return { top: rect.top - bounds.top, right: bounds.right - rect.right, shadow: style.boxShadow };
  })()`)
  assert.ok(focusGeometry.top >= 6 && focusGeometry.right >= 14, JSON.stringify(focusGeometry))
  assert.notEqual(focusGeometry.shadow, 'none')
  await evaluate(`document.querySelector(".notecards-settings-scroll").style.removeProperty("max-height")`)
  const focusScreen = await cdp('Page.captureScreenshot')
  await writeFile(join(testDir, 'artifacts', 'ratio-focus.png'), Buffer.from(focusScreen.data, 'base64'))
  const layoutGeometry = await evaluate(`(() => {
    const preview = document.querySelector(".notecards-preview");
    const rect = preview.getBoundingClientRect();
    const next = preview.querySelector(".notecards-page-edge.is-next");
    const edge = next.getBoundingClientRect();
    const midpoint = box => (box.top + box.bottom) / 2;
    const page = document.querySelector(".notecards-page-position").getBoundingClientRect();
    const buttons = [...document.querySelectorAll(".notecards-actions button")];
    const toolbar = document.querySelector(".notecards-grid").getBoundingClientRect();
    next.focus();
    const nextStyle = getComputedStyle(next);
    return {
      edgeWidth: edge.width,
      trackWidth: parseFloat(getComputedStyle(preview).gridTemplateColumns),
      aspect: edge.height / edge.width,
      edgeOffset: midpoint(edge) - midpoint(rect),
      buttonOffsets: buttons.map(el => midpoint(el.getBoundingClientRect()) - midpoint(page)),
      bottomOffset: toolbar.bottom - buttons[0].getBoundingClientRect().bottom,
      rightOffset: toolbar.right - buttons[1].getBoundingClientRect().right,
      outline: nextStyle.outlineStyle,
      shadow: nextStyle.boxShadow,
    };
  })()`)
  assert.ok(Math.abs(layoutGeometry.aspect - 1.2) < 0.01, JSON.stringify(layoutGeometry))
  assert.ok(Math.abs(layoutGeometry.edgeWidth - layoutGeometry.trackWidth) < 1)
  assert.ok(Math.abs(layoutGeometry.edgeOffset) < 1)
  assert.ok(layoutGeometry.buttonOffsets.every(offset => Math.abs(offset) < 1))
  assert.ok(Math.abs(layoutGeometry.bottomOffset) < 1 && Math.abs(layoutGeometry.rightOffset) < 1)
  assert.equal(layoutGeometry.outline, 'none')
  assert.equal(layoutGeometry.shadow, 'none')
  await cdp('Emulation.setDeviceMetricsOverride', { width: 590, height: 800, deviceScaleFactor: 1, mobile: false })
  try {
    assert.equal(await evaluate('matchMedia("(max-width: 620px)").matches'), true)
    const narrowOffset = await evaluate(`(() => {
      const page = document.querySelector(".notecards-page-position").getBoundingClientRect();
      const actions = document.querySelector(".notecards-actions").getBoundingClientRect();
      return (page.top + page.bottom - actions.top - actions.bottom) / 2;
    })()`)
    assert.ok(Math.abs(narrowOffset) < 1)
  } finally {
    await cdp('Emulation.clearDeviceMetricsOverride')
  }
  const controlGeometry = await evaluate(`(() => {
    const midpoint = el => { const rect = el.getBoundingClientRect(); return rect.top + rect.height / 2 }
    const offsets = Array.from(document.querySelectorAll(".notecards-controls select:not(.is-measuring)"),
      select => midpoint(select) - midpoint(select.closest(".setting-item").querySelector(".setting-item-name")));
    const swatch = document.querySelector(".notecards-swatch");
    const rect = swatch.getBoundingClientRect();
    return { offsets, width: rect.width, height: rect.height, radius: getComputedStyle(swatch).borderRadius };
  })()`)
  assert.ok(controlGeometry.offsets.every(offset => Math.abs(offset) < 2), JSON.stringify(controlGeometry))
  assert.equal(controlGeometry.width, controlGeometry.height)
  assert.equal(controlGeometry.radius, '50%')

  const preview = () => evaluate(`(async () => {
    const image = document.querySelector(".notecards-preview img");
    const data = await (await fetch(image.src)).blob();
    return new Promise(resolve => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result.split(",")[1]);
      reader.readAsDataURL(data);
    });
  })()`).then(data => Buffer.from(data, 'base64'))
  await choose('图片比例', '1:1')
  await waitFor(ready)
  assert.equal((await preview()).readUInt32BE(20), 1080)
  await choose('图片比例', '3:4')
  await waitFor(ready)
  assert.equal(await evaluate(pagePosition), '1 / 4')
  const first = await preview()
  assert.equal(first.subarray(1, 4).toString(), 'PNG')
  assert.equal(first.readUInt32BE(16), 1080)
  assert.equal(first.readUInt32BE(20), 1440)
  await writeFile(join(testDir, 'artifacts', 'page-01.png'), first)
  function toggleSetting(label) {
    return evaluate(`Array.from(document.querySelectorAll(".notecards-controls .setting-item"))
      .find(row => row.querySelector(".setting-item-name").textContent === ${JSON.stringify(label)})
      .querySelector(".checkbox-container").click()`)
  }
  await evaluate(`(() => {
    const stage = document.querySelector(".notecards-stage");
    const observer = new MutationObserver(() => {
      const body = stage.querySelector(".notecards-body:has(.notecards-indent-paragraph)");
      if (!body) return;
      const sizes = Array.from(body.querySelectorAll("p, h1, li, blockquote"), el => ({
        tag: el.tagName,
        normal: el.matches("p") && !el.closest("blockquote, li") && !!el.textContent.trim(),
        indent: parseFloat(getComputedStyle(el).textIndent),
      }));
      window.__notecardsIndent = sizes;
      observer.disconnect();
    });
    observer.observe(stage, { subtree: true, attributes: true, attributeFilter: ["class"] });
  })()`)
  await toggleSetting('中文首行缩进')
  await waitFor(ready)
  assert.notDeepEqual(await preview(), first)
  const indents = await evaluate('window.__notecardsIndent')
  assert.ok(indents.some(el => el.normal))
  assert.ok(indents.every(el => el.indent === (el.normal ? 72 : 0)), JSON.stringify(indents))
  await toggleSetting('中文首行缩进')
  await waitFor(ready)
  assert.deepEqual(await preview(), first)

  function setHex(value, index = 0) {
    return evaluate(`(() => {
      const input = document.querySelectorAll(".notecards-hex")[${index}];
      input.focus();
      input.value = ${JSON.stringify(value)};
      input.dispatchEvent(new Event("input", { bubbles: true }));
      const invalid = input.getAttribute("aria-invalid");
      input.blur();
      const swatch = document.querySelectorAll(".notecards-swatch")[${index}];
      return { text: input.value, color: swatch.value, invalid };
    })()`)
  }
  assert.deepEqual(await setHex(' F8F2E7 '), { text: '#f8f2e7', color: '#f8f2e7', invalid: null })
  await waitFor(ready)
  assert.notDeepEqual(await preview(), first)
  assert.deepEqual(await setHex('#zzzzzz'), { text: '#f8f2e7', color: '#f8f2e7', invalid: 'true' })
  assert.deepEqual(await setHex('#123456', 1), { text: '#123456', color: '#123456', invalid: null })
  assert.deepEqual(await setHex('#202124', 1), { text: '#202124', color: '#202124', invalid: null })
  await setHex('#ffffff')
  await waitFor(ready)
  assert.deepEqual(await preview(), first)
  // Route the save dialog to the disposable directory. The actual write path is unchanged.
  await evaluate(`(() => {
    const electron = window.require('electron');
    const remote = electron.remote ?? window.require('@electron/remote');
    if (!remote.dialog.showOpenDialog) throw new Error('Native folder dialog is not available.');
    window.__notecardsOriginalRemote = electron.remote;
    electron.remote = { dialog: { showOpenDialog: async () => ({
      canceled: false, filePaths: [${JSON.stringify(output)}]
    }) }};
    if (electron.remote === window.__notecardsOriginalRemote) throw new Error('Unable to route test folder picker.');
  })()`)
  pickerMocked = true
  await evaluate('document.querySelector(".notecards-actions button").click()')
  await waitFor('document.querySelector(".notecards-status").textContent.startsWith("已导出 1")')
  const exportedFirst = join(output, 'NoteCards 测试笔记-01.png')
  assert.deepEqual(await readFile(exportedFirst), first)
  await evaluate(`window.require('node:fs').unlinkSync(${JSON.stringify(exportedFirst)})`)

  async function pageEdge(direction) {
    const point = await evaluate(`(() => {
      const edge = document.querySelector(".notecards-page-edge.is-${direction}");
      const rect = edge.getBoundingClientRect();
      const x = rect.left + rect.width * 0.85;
      const y = rect.top + rect.height * 0.25;
      return { x, y, target: document.elementFromPoint(x, y) === edge };
    })()`)
    assert.equal(point.target, true)
    const { x, y } = point
    await cdp('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 })
    await cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 })
    await waitFor(ready)
  }
  await pageEdge('next')
  assert.equal(await evaluate(pagePosition), '2 / 4')
  await pageEdge('previous')
  assert.equal(await evaluate(pagePosition), '1 / 4')
  await evaluate(`(() => {
    const stage = document.querySelector(".notecards-stage");
    window.__notecardsTableSamples = new Promise(resolve => {
      const observer = new MutationObserver(() => {
        const row = stage.querySelector("thead tr");
        if (!row) return;
        const frame = row.closest(".notecards-frame").getBoundingClientRect();
        const points = Array.from(row.cells, cell => {
          const bounds = cell.getBoundingClientRect();
          return [Math.round(bounds.left - frame.left + bounds.width / 2), Math.round(bounds.top - frame.top + 4)];
        });
        observer.disconnect();
        resolve(points);
      });
      observer.observe(stage, { childList: true, subtree: true });
    });
  })()`)
  await pageEdge('next')
  const headerPixels = await evaluate(`(async () => {
    const image = document.querySelector(".notecards-preview-image");
    const canvas = document.createElement("canvas");
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext("2d");
    context.drawImage(image, 0, 0);
    const samples = (await window.__notecardsTableSamples)
      .map(([x, y]) => Array.from(context.getImageData(x, y, 1, 1).data));
    delete window.__notecardsTableSamples;
    return samples;
  })()`)
  assert.ok(headerPixels.length >= 2 && headerPixels[0][0] < 250, JSON.stringify(headerPixels))
  for (const pixel of headerPixels) assert.deepEqual(pixel, headerPixels[0])
  const defaultTable = await preview()
  await writeFile(join(testDir, 'artifacts', 'page-02.png'), defaultTable)
  await choose('卡片主题', 'memo')
  await waitFor(ready)
  const memoTable = await preview()
  assert.notDeepEqual(memoTable, defaultTable)
  assert.equal(memoTable.readUInt32BE(16), 1080)
  assert.equal(memoTable.readUInt32BE(20), 1440)
  const sourceHeader = await readFile(new URL('../assets/memo-header.jpg', import.meta.url))
  async function verifyMemoHeader(expectedWidth, background = [255, 255, 255], ink = 16) {
    const result = await evaluate(`(async () => {
      const img = document.querySelector(".notecards-preview-image");
      const source = new Image();
      source.src = "data:image/jpeg;base64,${sourceHeader.toString('base64')}";
      await source.decode();
      const canvas = document.createElement("canvas");
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      const ctx = canvas.getContext("2d");
      ctx.drawImage(img, 0, 0);
      const w = ${expectedWidth};
      const h = Math.round(w * source.naturalHeight / source.naturalWidth);
      const actual = ctx.getImageData((canvas.width - w) / 2, 64, w, h).data;
      const footer = ctx.getImageData(0, canvas.height - 175, canvas.width, 175).data;
      const expectedCanvas = document.createElement("canvas");
      expectedCanvas.width = w;
      expectedCanvas.height = h;
      const expectedCtx = expectedCanvas.getContext("2d");
      if (w > source.naturalWidth) expectedCtx.imageSmoothingQuality = "high";
      expectedCtx.drawImage(source, 0, 0, w, h);
      const expected = expectedCtx.getImageData(0, 0, w, h).data;
      const background = ${JSON.stringify(background)};
      const actualBackground = (pixels, i) => background.every((color, channel) =>
        pixels[i + channel] === color && pixels[i + 3] === 255);
      let ink = 0, matchingInk = 0, space = 0, matchingSpace = 0, footerInk = 0;
      for (let i = 0; i < actual.length; i += 4) {
        if (expected[i] < 36) {
          ink++;
          if (Math.abs(actual[i] - ${ink}) < 40) matchingInk++;
        } else if (expected[i] >= 235) {
          space++;
          if (actualBackground(actual, i)) matchingSpace++;
        }
      }
      for (let i = 0; i < footer.length; i += 4) {
        if (!actualBackground(footer, i)) footerInk++;
      }
      return { width: w, height: h, ink, inkMatch: matchingInk / ink, backgroundMatch: matchingSpace / space, footerInk };
    })()`)
    assert.equal(result.width, expectedWidth)
    assert.ok(result.ink > 1000 && result.inkMatch > 0.96, JSON.stringify(result))
    assert.ok(result.backgroundMatch > 0.995, JSON.stringify(result))
    assert.equal(result.footerInk, 0)
    return result
  }
  const headerProof = await verifyMemoHeader(1032)
  await writeFile(join(testDir, 'artifacts', 'memo-page-02.png'), memoTable)

  await choose('图片比例', 'custom')
  await evaluate(`(() => {
    const width = document.querySelector('input[aria-label="宽度（px）"]');
    width.value = "1600";
    width.dispatchEvent(new Event("input", { bubbles: true }));
    const height = document.querySelector('input[aria-label="高度（px）"]');
    height.value = "1440";
    height.dispatchEvent(new Event("input", { bubbles: true }));
  })()`)
  await waitFor(ready)
  const wideHeaderProof = await verifyMemoHeader(1530)
  await writeFile(join(testDir, 'artifacts', 'memo-page-wide.png'), await preview())
  await choose('图片比例', '3:4')
  await waitFor(ready)
  assert.deepEqual(await preview(), memoTable)
  await setHex('#f4e2bb')
  await waitFor(ready)
  const warmHeaderProof = await verifyMemoHeader(1032, [244, 226, 187])
  await writeFile(join(testDir, 'artifacts', 'memo-warm-background.png'), await preview())
  await setHex('#263645')
  await setHex('#e9eef2', 1)
  await waitFor(ready)
  const darkHeaderProof = await verifyMemoHeader(1032, [38, 54, 69], 244)
  await writeFile(join(testDir, 'artifacts', 'memo-dark-background.png'), await preview())
  await setHex('#ffffff')
  await setHex('#202124', 1)
  await waitFor(ready)
  assert.deepEqual(await preview(), memoTable)
  await evaluate(`(() => {
    const rule = document.createElement("style");
    rule.id = "test-host-theme";
    rule.textContent = ".notecards-frame * { color: magenta !important; background: lime !important; }";
    document.head.append(rule);
  })()`)
  try {
    await choose('卡片主题', 'memo')
    await waitFor(ready)
    assert.deepEqual(await preview(), memoTable)
  } finally {
    await evaluate('document.querySelector("#test-host-theme").remove()')
  }
  await choose('卡片主题', 'default')
  await waitFor(ready)
  assert.deepEqual(await preview(), defaultTable)
  await pageEdge('next')
  const images = await preview()
  assert.ok(imageRequests > 0, 'The HTTP image should have been requested.')
  await writeFile(join(testDir, 'artifacts', 'page-03.png'), images)
  const imageCenters = await evaluate(`(() => {
    const img = document.querySelector(".notecards-preview-image");
    const canvas = document.createElement("canvas");
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    const ctx = canvas.getContext("2d");
    ctx.drawImage(img, 0, 0);
    const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const widths = new Map();
    for (let y = 0; y < canvas.height; y++) {
      let left = canvas.width, right = -1;
      for (let x = 0; x < canvas.width; x++) {
        const i = (y * canvas.width + x) * 4;
        if (data[i] === 29 && data[i + 1] === 83 && data[i + 2] === 73) {
          left = Math.min(left, x);
          right = Math.max(right, x);
        }
      }
      if (right - left > 300) widths.set(right - left, (left + right) / 2);
    }
    return [...widths.values()];
  })()`)
  assert.ok(imageCenters.length >= 2 && imageCenters.every(x => Math.abs(x - 540) < 2), JSON.stringify(imageCenters))
  await pageEdge('next')

  async function textBounds() {
    return evaluate(`(() => {
      const img = document.querySelector(".notecards-preview img");
      const cvs = document.createElement("canvas");
      cvs.width = img.naturalWidth;
      cvs.height = img.naturalHeight;
      const ctx = cvs.getContext("2d");
      ctx.drawImage(img, 0, 0);
      const { data } = ctx.getImageData(0, 0, cvs.width, cvs.height);
      let min = cvs.height, max = -1, ink = 0, paper = 0;
      for (let y = 0; y < cvs.height; y++) {
        for (let x = 0; x < cvs.width; x++) {
          const i = (y * cvs.width + x) * 4;
          if (data[i] < 135 && data[i + 1] < 135 && data[i + 2] < 135 && data[i + 3] === 255) {
            min = Math.min(min, y);
            max = Math.max(max, y);
            ink++;
          }
          if (data[i] === 255 && data[i + 3] === 255) paper++;
        }
      }
      return { min, max, ink, paper };
    })()`)
  }
  const center = await textBounds()
  assert.ok(center.ink > 800 && center.paper > 1_000_000, JSON.stringify(center))
  assert.ok(Math.abs((center.min + center.max) / 2 - 720) < 12, JSON.stringify(center))
  await choose('垂直对齐', 'top')
  await waitFor(ready)
  assert.ok((await textBounds()).max < 165)
  await choose('垂直对齐', 'bottom')
  await waitFor(ready)
  assert.ok((await textBounds()).min > 1275)
  await choose('垂直对齐', 'center')
  await waitFor(ready)

  await toggleSetting('显示页码')
  await waitFor(ready)
  assert.ok((await textBounds()).max > 1300, 'The PNG should contain the bottom page number.')
  await choose('卡片主题', 'memo')
  await waitFor(ready)
  await choose('图片比例', '3:5')
  await waitFor(ready)
  assert.equal(await evaluate(pagePosition), '4 / 4')
  const lastWithNumber = await preview()
  await evaluate('document.querySelector(".notecards-actions button:last-child").click()')
  await waitFor('document.querySelector(".notecards-status").textContent.startsWith("已导出 4")')
  assert.equal((await readdir(output)).length, 4)
  for (const entry of await readdir(output)) {
    const png = await readFile(join(output, entry))
    assert.equal(png.readUInt32BE(16), 1080)
    assert.equal(png.readUInt32BE(20), 1800)
  }
  assert.deepEqual(await readFile(join(output, 'NoteCards 测试笔记-04.png')), lastWithNumber)
  await writeFile(join(testDir, 'artifacts', 'page-04-numbered.png'), lastWithNumber)

  await choose('图片比例', 'custom')
  await evaluate(`(() => {
    for (const input of [...document.querySelectorAll(".notecards-controls input[type=number]")].slice(0, 2)) {
      input.value = "256";
      input.dispatchEvent(new Event("input", { bubbles: true }));
    }
  })()`)
  await waitFor('document.querySelector(".notecards-status").classList.contains("is-warning")')
  assert.match(await evaluate('document.querySelector(".notecards-status").textContent'), /超出图片范围/u)
  assert.equal(await evaluate('Array.from(document.querySelectorAll(".notecards-actions button")).every(button => button.disabled)'), true)
  assert.equal(await evaluate(`(() => {
    const settings = document.querySelector(".notecards-settings-scroll");
    const actions = document.querySelector(".notecards-actions");
    settings.scrollTop = settings.scrollHeight;
    const toggle = settings.querySelector(".checkbox-container");
    const edge = settings.getBoundingClientRect().bottom;
    return toggle.getBoundingClientRect().bottom <= edge && edge <= actions.getBoundingClientRect().top;
  })()`), true)
  await waitFor(`app.vault.adapter.read(".obsidian/plugins/notecards/data.json")
    .then(raw => JSON.parse(raw).height === 256 && JSON.parse(raw).size === "custom"
      && JSON.parse(raw).showPageNumbers && JSON.parse(raw).theme === "memo")
    .catch(() => false)`)
  const screen = await cdp('Page.captureScreenshot')
  await writeFile(join(testDir, 'artifacts', 'overflow.png'), Buffer.from(screen.data, 'base64'))
  console.log('Memo header pixel check:', headerProof, wideHeaderProof, warmHeaderProof, darkHeaderProof)
  console.log('Desktop smoke passed. PNG artifacts:', join(testDir, 'artifacts'))
} finally {
  if (pickerMocked) {
    await evaluate(`(() => {
      window.require('electron').remote = window.__notecardsOriginalRemote;
      delete window.__notecardsOriginalRemote;
    })()`)
  }
  server.close()
  socket.close()
}
