const RASTER_MIME_TYPES = new Set(['image/jpeg', 'image/png'])
const SVG_MIME_TYPE = 'image/svg+xml'
const SAFE_DATA_IMAGE = /^data:image\/(?:png|jpe?g|gif|webp);base64,/i
const FORBIDDEN_ELEMENTS = 'script, foreignObject, iframe, object, embed, link'

const hasSvgExtension = (name: string) => name.toLowerCase().endsWith('.svg')
const svgSources = new WeakMap<HTMLImageElement, string>()

export type PlanObjectUrl = { url: string; svgSource?: string }

export function registerSvgPlanSource(image: HTMLImageElement, source: string) {
  svgSources.set(image, source)
}

export function getSvgPlanSource(image: HTMLImageElement) {
  return svgSources.get(image) ?? null
}

export function isSupportedPlanFile(file: Pick<File, 'name' | 'type'>) {
  return RASTER_MIME_TYPES.has(file.type) || file.type === SVG_MIME_TYPE || hasSvgExtension(file.name)
}

function assertSafeReference(value: string) {
  const reference = value.trim().replace(/^['"]|['"]$/g, '')
  if (!reference || reference.startsWith('#') || SAFE_DATA_IMAGE.test(reference)) return
  throw new Error('SVG содержит внешний ресурс. В целях локальности файл не загружен')
}

export function sanitizeSvgText(source: string) {
  const document = new DOMParser().parseFromString(source, SVG_MIME_TYPE)
  if (document.querySelector('parsererror') || document.documentElement.localName.toLowerCase() !== 'svg') {
    throw new Error('Не удалось прочитать SVG')
  }

  document.querySelectorAll(FORBIDDEN_ELEMENTS).forEach(element => element.remove())
  document.querySelectorAll('*').forEach(element => {
    for (const attribute of [...element.attributes]) {
      const name = attribute.name.toLowerCase()
      const value = attribute.value
      if (name.startsWith('on')) {
        element.removeAttribute(attribute.name)
        continue
      }
      if (name === 'href' || name === 'xlink:href') assertSafeReference(value)
      if (name === 'style' && /@import/i.test(value)) assertSafeReference(value)
      for (const match of value.matchAll(/url\(([^)]+)\)/gi)) assertSafeReference(match[1])
    }
  })
  document.querySelectorAll('style').forEach(element => {
    const css = element.textContent ?? ''
    if (/@import/i.test(css)) throw new Error('SVG содержит внешний стиль. В целях локальности файл не загружен')
    for (const match of css.matchAll(/url\(([^)]+)\)/gi)) assertSafeReference(match[1])
  })

  const root = document.documentElement
  if ((!root.hasAttribute('width') || !root.hasAttribute('height')) && root.hasAttribute('viewBox')) {
    const values = root.getAttribute('viewBox')!.trim().split(/[\s,]+/).map(Number)
    if (values.length === 4 && values.every(Number.isFinite) && values[2] > 0 && values[3] > 0) {
      if (!root.hasAttribute('width')) root.setAttribute('width', String(values[2]))
      if (!root.hasAttribute('height')) root.setAttribute('height', String(values[3]))
    }
  }

  return new XMLSerializer().serializeToString(root)
}

export async function createPlanObjectUrl(file: File): Promise<PlanObjectUrl> {
  if (!hasSvgExtension(file.name) && file.type !== SVG_MIME_TYPE) return { url: URL.createObjectURL(file) }
  const safeSvg = sanitizeSvgText(await file.text())
  return {
    url: URL.createObjectURL(new Blob([safeSvg], { type: `${SVG_MIME_TYPE};charset=utf-8` })),
    svgSource: safeSvg,
  }
}
