import { App, Component, MarkdownRenderer, requestUrl } from 'obsidian'
import { alignments, CardSettings, dimensions, fonts } from './settings'
import cardStyles from '../styles.css'
import memoHeaderUrl from '../assets/memo-header.jpg'

export interface RenderedCard {
  png: Blob
  overflow: boolean
}

const svgNamespace = 'http://www.w3.org/2000/svg'

// Capture layout and typography from the mounted card. Interaction styles belong to the modal.
const capturedProperties = `
  display position top right bottom left box-sizing width height min-width min-height max-width max-height
  margin-top margin-right margin-bottom margin-left padding-top padding-right padding-bottom padding-left
  flex-direction flex-grow flex-shrink flex-basis align-items align-self justify-content gap
  overflow-x overflow-y overflow-wrap white-space word-break tab-size vertical-align
  color opacity background-color border-radius border-top border-right border-bottom border-left
  border-collapse border-spacing table-layout caption-side object-fit object-position
  font-family font-size font-style font-weight font-variant font-variant-ligatures font-feature-settings line-height
  text-align text-decoration-line text-decoration-color text-decoration-style text-indent text-transform
  letter-spacing word-spacing direction list-style-type list-style-position
  fill stroke stroke-width stroke-linecap stroke-linejoin paint-order
`.trim().split(/\s+/u)

function timeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout>
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(message)), ms) }),
  ]).finally(() => clearTimeout(timer))
}

function toDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(reader.error ?? new Error('无法读取图片数据。'))
    reader.readAsDataURL(blob)
  })
}

async function embedImage(img: HTMLImageElement): Promise<void> {
  const href = img.currentSrc || img.src
  if (!href) throw new Error('图片缺少地址。')
  const label = img.alt || '未命名图片'
  try {
    if (!href.startsWith('data:')) {
      // requestUrl also loads public images whose servers disallow renderer CORS requests.
      const blob = await timeout((async () => {
        if (/^https?:/iu.test(href)) {
          const response = await requestUrl({ url: href })
          const mime = Object.entries(response.headers)
            .find(([name]) => name.toLowerCase() === 'content-type')?.[1]
          return new Blob([response.arrayBuffer], { type: mime?.split(';')[0] })
        }
        const response = await fetch(href)
        if (!response.ok) throw new Error(String(response.status))
        return response.blob()
      })(), 15_000, '图片加载超时。')
      img.removeAttribute('srcset')
      img.src = await toDataUrl(blob)
    }
    img.removeAttribute('loading')
    await timeout(img.decode(), 5_000, '图片解码超时。')
  } catch {
    throw new Error(`无法加载图片「${label}」。请检查图片路径或网络地址。`)
  }
}

async function prepareMemoHeader(image: HTMLImageElement, cardWidth: number, cardHeight: number, settings: CardSettings): Promise<void> {
  const inset = Math.round(cardWidth * 0.022)
  const width = cardWidth - 2 * inset
  image.style.width = `${width}px`
  image.style.top = `-${Math.min(settings.padding, Math.round(cardHeight * 0.018), 30)}px`
  await image.decode()

  const canvas = image.ownerDocument.createElement('canvas')
  canvas.width = image.naturalWidth
  canvas.height = image.naturalHeight
  const context = canvas.getContext('2d')
  if (!context) throw new Error('无法处理页眉图片。')
  context.drawImage(image, 0, 0)
  const pixels = context.getImageData(0, 0, canvas.width, canvas.height)
  const background = Number.parseInt(settings.background.slice(1), 16)
  const backgroundLightness = ((background >> 16) * 0.2126) +
    (((background >> 8) & 255) * 0.7152) + ((background & 255) * 0.0722)
  const ink = backgroundLightness < 120 ? 244 : 16
  // Convert luminance to opacity so even the antialiased edges blend with the card.
  const whitePoint = 170
  const blackPoint = 16
  for (let i = 0; i < pixels.data.length; i += 4) {
    const brightness = pixels.data[i] * 0.2126 + pixels.data[i + 1] * 0.7152 + pixels.data[i + 2] * 0.0722
    pixels.data[i] = ink
    pixels.data[i + 1] = ink
    pixels.data[i + 2] = ink
    pixels.data[i + 3] = (whitePoint - brightness) * 255 / (whitePoint - blackPoint)
  }
  context.putImageData(pixels, 0, 0)

  let output = canvas
  if (width > canvas.width) {
    output = image.ownerDocument.createElement('canvas')
    output.width = width
    output.height = Math.round(width * canvas.height / canvas.width)
    const scaled = output.getContext('2d')
    if (!scaled) throw new Error('无法调整页眉图片的尺寸。')
    scaled.imageSmoothingQuality = 'high'
    scaled.drawImage(canvas, 0, 0, output.width, output.height)
  }
  image.src = output.toDataURL('image/png')
  await image.decode()
}

function overflowed(layout: HTMLElement, body: HTMLElement, pageNumber?: HTMLElement): boolean {
  const available = layout.getBoundingClientRect()
  const content = body.getBoundingClientRect()
  const tolerance = 1
  return content.top < available.top - tolerance ||
    content.bottom > available.bottom + tolerance ||
    body.scrollWidth > body.clientWidth + tolerance ||
    body.scrollHeight > body.clientHeight + tolerance ||
    (pageNumber !== undefined && pageNumber.scrollWidth > pageNumber.clientWidth + tolerance)
}

export async function rasterize(frame: HTMLElement, width: number, height: number): Promise<Blob> {
  const doc = frame.ownerDocument
  const clone = frame.cloneNode(true) as HTMLElement
  const copies = [clone, ...clone.querySelectorAll<HTMLElement | SVGElement>('*')]
  const originals = [frame, ...frame.querySelectorAll('*')]

  originals.forEach((original, index) => {
    const copy = copies[index]
    if (!copy.style) return
    const computed = doc.defaultView!.getComputedStyle(original)
    copy.removeAttribute('style')
    for (const name of capturedProperties) {
      // Widths on inline descendants are ignored, and fixed computed table
      // cell heights can change intrinsic table layout during serialization.
      if (copy.matches('td, th, tr') && (name === 'width' || name === 'height')) continue
      const value = computed.getPropertyValue(name)
      if (value) copy.style.setProperty(name, value)
    }
  })

  const svg = doc.createElementNS(svgNamespace, 'svg')
  svg.setAttribute('width', String(width))
  svg.setAttribute('height', String(height))
  const foreign = doc.createElementNS(svgNamespace, 'foreignObject')
  foreign.setAttribute('width', '100%')
  foreign.setAttribute('height', '100%')
  foreign.append(clone)
  svg.append(foreign)
  const data = new XMLSerializer().serializeToString(svg)
  const url = await toDataUrl(new Blob([data], { type: 'image/svg+xml;charset=utf-8' }))

  const image = doc.createElement('img')
  image.src = url
  await image.decode()
  const canvas = doc.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('无法创建 PNG 画布。')
  ctx.drawImage(image, 0, 0, width, height)
  return new Promise((resolve, reject) => {
    canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('无法编码 PNG。')), 'image/png')
  })
}

export async function renderCard(
  app: App, stage: HTMLElement, markdown: string, sourcePath: string, settings: CardSettings,
  pageLabel?: string,
): Promise<RenderedCard> {
  const [width, height] = dimensions(settings)
  const frame = stage.createDiv('notecards-frame')
  const layout = frame.createDiv('notecards-layout')
  layout.style.justifyContent = `safe ${alignments[settings.alignment]}`
  const body = layout.createDiv('notecards-body markdown-rendered')
  const pageNumber = pageLabel ? frame.createDiv({ cls: 'notecards-page-number', text: pageLabel }) : undefined
  Object.assign(frame.style, {
    width: `${width}px`,
    height: `${height}px`,
    fontFamily: fonts[settings.font],
    fontSize: `${settings.fontSize}px`,
    lineHeight: String(settings.lineHeight),
    padding: `${settings.padding}px`,
    backgroundColor: settings.background,
    color: settings.color,
  })
  const component = new Component()
  component.load()
  let themeHost: HTMLElement | undefined
  try {
    await MarkdownRenderer.render(app, markdown, body, sourcePath, component)
    for (const paragraph of body.querySelectorAll('p:has(img)')) {
      if (!paragraph.textContent?.trim()) paragraph.classList.add('notecards-image-line')
    }
    if (settings.indentParagraphs) {
      for (const paragraph of body.querySelectorAll(':scope > p, :scope > .el-p > p')) {
        if (paragraph.textContent?.trim()) paragraph.classList.add('notecards-indent-paragraph')
      }
    }
    await Promise.all(Array.from(body.querySelectorAll('img'), embedImage))
    if (settings.theme === 'memo') {
      frame.classList.add('notecards-theme-memo')
      const header = frame.createEl('img', {
        cls: 'notecards-memo-header',
        attr: { src: memoHeaderUrl, alt: '' },
      })
      frame.prepend(header)
      // Let Obsidian resolve Markdown and attachments in its own DOM, then lay out the card in isolation.
      themeHost = stage.createDiv()
      const root = themeHost.attachShadow({ mode: 'open' })
      const stylesheet = frame.ownerDocument.createElement('style')
      stylesheet.textContent = cardStyles
      root.append(stylesheet, frame)
      await prepareMemoHeader(header, width, height, settings)
    }
    await body.ownerDocument.fonts.ready
    const overflow = overflowed(layout, body, pageNumber)
    return { png: await rasterize(frame, width, height), overflow }
  } finally {
    component.unload()
    frame.remove()
    themeHost?.remove()
  }
}
