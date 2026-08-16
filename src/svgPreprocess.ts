import type { DetectionFrame } from './opencvPreprocess'
import type { Point } from './types'
import { getSvgPlanSource } from './svgPlan'

const SVG_MIME_TYPE = 'image/svg+xml'
const STRUCTURAL_LAYER_MARKERS = ['Окна', 'двери', 'Перегородки', 'Шахты', 'Несущие', 'Лестницы', 'лифты']
const GEOMETRY_LAYER_MARKERS = ['Окна', 'Перегородки', 'Шахты', 'Несущие', 'Лестницы', 'лифты']
const PARTITION_LAYER_MARKERS = ['Перегородки']
const HEAVY_LAYER_MARKERS = ['Несущие', 'Шахты', 'Лестницы', 'лифты']
const NON_STRUCTURAL_MARKERS = [
  'мебел', 'mebel', 'furniture', 'fixture', 'оборудован', 'сантех', 'текст', 'text',
  'label', 'таблич', 'размер', 'dimension', 'annotation', 'flatArea',
]

function decodeIllustratorId(id: string) {
  return id.replace(/_x([0-9a-f]{4})_/gi, (_, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)))
}

function buildLayerSvg(source: string, markers: string[]) {
  const document = new DOMParser().parseFromString(source, SVG_MIME_TYPE)
  const root = document.documentElement
  if (document.querySelector('parsererror') || root.localName.toLowerCase() !== 'svg') {
    throw new Error('Не удалось подготовить конструктивные слои SVG')
  }

  const groups = [...root.children].filter(element => element.localName.toLowerCase() === 'g')
  const structuralGroups = groups.filter(group => {
    const name = decodeIllustratorId(group.id).toLocaleLowerCase('ru')
    return markers.some(marker => name.includes(marker.toLocaleLowerCase('ru')))
  })
  if (!structuralGroups.length) return null
  const keep = new Set(structuralGroups)
  groups.forEach(group => { if (!keep.has(group)) group.remove() })
  return new XMLSerializer().serializeToString(root)
}

export function buildStructuralSvg(source: string) {
  return buildLayerSvg(source, STRUCTURAL_LAYER_MARKERS)
}

export function buildGenericStructuralSvg(source: string) {
  const parsed = new DOMParser().parseFromString(source, SVG_MIME_TYPE)
  const root = parsed.documentElement
  if (parsed.querySelector('parsererror') || root.localName.toLowerCase() !== 'svg') return null
  root.querySelectorAll('script,foreignObject,iframe,object,embed,style,text,image').forEach(element => element.remove())
  root.querySelectorAll('*').forEach(element => {
    const identity = decodeIllustratorId(`${element.id} ${element.getAttribute('class') ?? ''}`).toLocaleLowerCase('ru')
    if (element.id.toLocaleLowerCase() === 'background' || NON_STRUCTURAL_MARKERS.some(marker => identity.includes(marker.toLocaleLowerCase('ru')))) {
      element.remove()
    }
  })
  return root.querySelector('path,rect,line,polyline,polygon,circle,ellipse,use')
    ? new XMLSerializer().serializeToString(root)
    : null
}

function svgViewport(source: string) {
  const root = new DOMParser().parseFromString(source, SVG_MIME_TYPE).documentElement
  const values = (root.getAttribute('viewBox') ?? '').trim().split(/[\s,]+/).map(Number)
  return values.length === 4 && values.every(Number.isFinite) && values[2] > 0 && values[3] > 0
    ? { x: values[0], y: values[1], width: values[2], height: values[3] }
    : null
}

function extractApartmentSeeds(source: string) {
  const parsed = new DOMParser().parseFromString(source, SVG_MIME_TYPE)
  const svg = document.importNode(parsed.documentElement, true) as unknown as SVGSVGElement
  svg.style.position = 'fixed'
  svg.style.left = '-10000px'
  svg.style.top = '-10000px'
  svg.style.visibility = 'hidden'
  document.body.append(svg)
  try {
    const tableLayer = [...svg.children].find(element => decodeIllustratorId(element.id).toLocaleLowerCase('ru').includes('таблички'))
    if (!(tableLayer instanceof SVGGElement)) return []
    return [...tableLayer.children]
      .filter((element): element is SVGGraphicsElement => element instanceof SVGGraphicsElement)
      .map(element => element.getBBox())
      .filter(box => box.width > 2 && box.height > 2)
      .map(box => ({ x: box.x + box.width / 2, y: box.y + box.height / 2 }))
  } finally {
    svg.remove()
  }
}

function extractFlatAreaSeeds(source: string) {
  const parsed = new DOMParser().parseFromString(source, SVG_MIME_TYPE)
  const svg = document.importNode(parsed.documentElement, true) as unknown as SVGSVGElement
  svg.style.position = 'fixed'
  svg.style.left = '-10000px'
  svg.style.top = '-10000px'
  svg.style.visibility = 'hidden'
  document.body.append(svg)
  try {
    return [...svg.querySelectorAll('.flatArea,[data-room-area]')]
      .filter((element): element is SVGGraphicsElement => element instanceof SVGGraphicsElement)
      .map(element => element.getBBox())
      .filter(box => box.width > 2 && box.height > 2)
      .map(box => ({ x: box.x + box.width / 2, y: box.y + box.height / 2 }))
  } finally {
    svg.remove()
  }
}

function extractSemanticApartmentOutlines(source: string) {
  const parsed = new DOMParser().parseFromString(source, SVG_MIME_TYPE)
  const svg = document.importNode(parsed.documentElement, true) as unknown as SVGSVGElement
  svg.style.position = 'fixed'
  svg.style.left = '-10000px'
  svg.style.top = '-10000px'
  svg.style.visibility = 'hidden'
  document.body.append(svg)
  try {
    const candidates = [...svg.querySelectorAll('[data-apartment-outline],.apartment-outline,.flat-outline')]
    return candidates.flatMap(element => {
      const geometry = element as SVGGeometryElement
      if (typeof geometry.getTotalLength !== 'function' || typeof geometry.getPointAtLength !== 'function') return []
      let length = 0
      try { length = geometry.getTotalLength() } catch { return [] }
      if (!Number.isFinite(length) || length <= 0) return []
      const sampleCount = Math.max(24, Math.min(720, Math.ceil(length / 5)))
      const matrix = geometry.getCTM()
      const points: Point[] = []
      for (let index = 0; index < sampleCount; index += 1) {
        const sourcePoint = geometry.getPointAtLength(length * index / sampleCount)
        const point = matrix ? new DOMPoint(sourcePoint.x, sourcePoint.y).matrixTransform(matrix) : sourcePoint
        if (!points.length || Math.hypot(point.x - points.at(-1)!.x, point.y - points.at(-1)!.y) > 0.5) points.push({ x: point.x, y: point.y })
      }
      return points.length >= 3 ? [points] : []
    })
  } finally {
    svg.remove()
  }
}

export function createStructuralDetectionFrame(source: Uint8ClampedArray, width: number, height: number): DetectionFrame {
  let minX = width
  let minY = height
  let maxX = -1
  let maxY = -1
  const structure = new Uint8Array(width * height)
  for (let index = 0; index < structure.length; index += 1) {
    const offset = index * 4
    const isDark = source[offset + 3] > 18 && Math.max(source[offset], source[offset + 1], source[offset + 2]) < 225
    if (!isDark) continue
    structure[index] = 1
    const x = index % width
    const y = Math.floor(index / width)
    minX = Math.min(minX, x)
    minY = Math.min(minY, y)
    maxX = Math.max(maxX, x)
    maxY = Math.max(maxY, y)
  }
  if (maxX < minX || maxY < minY) throw new Error('В SVG не найдены конструктивные линии')

  const output = new Uint8ClampedArray(width * height * 4)
  for (let index = 0; index < structure.length; index += 1) {
    const x = index % width
    const y = Math.floor(index / width)
    const inside = x >= minX && x <= maxX && y >= minY && y <= maxY
    const tone = inside && !structure[index] ? 255 : 0
    const offset = index * 4
    output[offset] = tone
    output[offset + 1] = tone
    output[offset + 2] = tone
    output[offset + 3] = 255
  }
  return { data: output, width, height }
}

function loadSvg(source: string) {
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const url = URL.createObjectURL(new Blob([source], { type: `${SVG_MIME_TYPE};charset=utf-8` }))
    const image = new Image()
    image.onload = () => { URL.revokeObjectURL(url); resolve(image) }
    image.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Не удалось отрисовать конструктивные слои SVG')) }
    image.src = url
  })
}

function rasterizeLayer(image: HTMLImageElement, width: number, height: number) {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext('2d', { willReadFrequently: true })!
  context.clearRect(0, 0, width, height)
  context.drawImage(image, 0, 0, width, height)
  return context.getImageData(0, 0, width, height).data
}

function buildWallClasses(partitions: Uint8ClampedArray | null, heavy: Uint8ClampedArray | null, width: number, height: number) {
  const classes = new Uint8Array(width * height)
  const isInk = (data: Uint8ClampedArray, index: number) => {
    const offset = index * 4
    return data[offset + 3] > 18 && Math.max(data[offset], data[offset + 1], data[offset + 2]) < 225
  }
  for (let index = 0; index < classes.length; index += 1) {
    if (partitions && isInk(partitions, index)) classes[index] = 1
    if (heavy && isInk(heavy, index)) classes[index] = 2
  }
  return classes.some(Boolean) ? classes : undefined
}

function buildInkMask(data: Uint8ClampedArray, width: number, height: number) {
  const mask = new Uint8Array(width * height)
  for (let index = 0; index < mask.length; index += 1) {
    const offset = index * 4
    mask[index] = Number(data[offset + 3] > 18 && Math.max(data[offset], data[offset + 1], data[offset + 2]) < 225)
  }
  return mask
}

export async function preprocessSvgLayers(image: HTMLImageElement): Promise<DetectionFrame | null> {
  const source = getSvgPlanSource(image)
  if (!source) return null
  const namedStructuralSvg = buildStructuralSvg(source)
  const structuralSvg = namedStructuralSvg ?? buildGenericStructuralSvg(source)
  if (!structuralSvg) return null
  const geometrySvg = namedStructuralSvg ? buildLayerSvg(source, GEOMETRY_LAYER_MARKERS) : structuralSvg
  const partitionSvg = namedStructuralSvg ? buildLayerSvg(source, PARTITION_LAYER_MARKERS) : null
  const heavySvg = namedStructuralSvg ? buildLayerSvg(source, HEAVY_LAYER_MARKERS) : null
  const [structuralImage, geometryImage, partitionImage, heavyImage] = await Promise.all([
    loadSvg(structuralSvg),
    geometrySvg ? loadSvg(geometrySvg) : Promise.resolve(null),
    partitionSvg ? loadSvg(partitionSvg) : Promise.resolve(null),
    heavySvg ? loadSvg(heavySvg) : Promise.resolve(null),
  ])
  const height = Math.min(760, image.naturalHeight)
  const scale = height / image.naturalHeight
  const width = Math.max(1, Math.round(image.naturalWidth * scale))
  const structuralData = rasterizeLayer(structuralImage, width, height)
  const frame = createStructuralDetectionFrame(structuralData, width, height)
  const geometryWalls = geometryImage ? buildInkMask(rasterizeLayer(geometryImage, width, height), width, height) : undefined
  const wallClasses = buildWallClasses(
    partitionImage ? rasterizeLayer(partitionImage, width, height) : null,
    heavyImage ? rasterizeLayer(heavyImage, width, height) : null,
    width,
    height,
  )
  const viewport = svgViewport(source)
  const toAnalysisPoint = (point: Point) => viewport
    ? { x: (point.x - viewport.x) / viewport.width * width, y: (point.y - viewport.y) / viewport.height * height }
    : { x: point.x * width / image.naturalWidth, y: point.y * height / image.naturalHeight }
  const seeds = extractApartmentSeeds(source).map(toAnalysisPoint)
  const flatAreaSeeds = namedStructuralSvg ? [] : extractFlatAreaSeeds(source).map(toAnalysisPoint)
  const svgApartmentOutlines = extractSemanticApartmentOutlines(source).map(outline => outline.map(toAnalysisPoint))
  const svgMode = svgApartmentOutlines.length ? 'semantic-outline' : namedStructuralSvg ? 'layers' : 'generic'
  return {
    ...frame,
    ...(seeds.length >= 2 ? { seeds } : flatAreaSeeds.length ? { seeds: flatAreaSeeds, svgSingleApartment: true } : {}),
    ...(svgApartmentOutlines.length ? { svgApartmentOutlines } : {}),
    wallClasses,
    geometryWalls,
    svgMode,
  }
}
