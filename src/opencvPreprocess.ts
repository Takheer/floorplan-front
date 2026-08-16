import type { OpenCV } from '@opencvjs/web'
import type { Apartment, Point } from './types'

export type DetectionFrame = {
  data: Uint8ClampedArray
  width: number
  height: number
  seeds?: Point[]
  wallClasses?: Uint8Array
  geometryWalls?: Uint8Array
  neuralWalls?: boolean
  svgApartmentOutlines?: Point[][]
  svgSingleApartment?: boolean
  svgMode?: 'layers' | 'generic' | 'semantic-outline'
}

let openCvPromise: Promise<typeof OpenCV> | null = null

export function loadOpenCv() {
  openCvPromise ??= import('@opencvjs/web').then(module => module.loadOpenCV())
  return openCvPromise
}

function polygonArea(points: Point[]) {
  let area = 0
  for (let index = 0; index < points.length; index += 1) {
    const next = points[(index + 1) % points.length]
    area += points[index].x * next.y - next.x * points[index].y
  }
  return Math.abs(area) / 2
}

const totalArea = (apartments: Apartment[]) => apartments.reduce((sum, apartment) =>
  sum + apartment.polygons.reduce((polygonSum, polygon) => polygonSum + polygonArea(polygon), 0), 0)

export function chooseSaferDetection(classic: Apartment[], enhanced: Apartment[]) {
  if (!classic.length) return { apartments: enhanced, used: 'opencv' as const }
  if (!enhanced.length) return { apartments: classic, used: 'classic' as const }
  const allowedMissing = Math.max(1, Math.floor(classic.length * 0.15))
  const classicArea = totalArea(classic)
  const enhancedArea = totalArea(enhanced)
  const losesApartments = enhanced.length < classic.length - allowedMissing
  const losesArea = classicArea > 0 && enhancedArea < classicArea * 0.78
  const excessiveSplit = enhanced.length > classic.length + Math.max(2, Math.ceil(classic.length * 0.45))
  return losesApartments || losesArea || excessiveSplit
    ? { apartments: classic, used: 'classic' as const }
    : { apartments: enhanced, used: 'opencv' as const }
}

export async function preprocessWithOpenCv(image: HTMLImageElement): Promise<DetectionFrame> {
  const cv = await loadOpenCv()
  const height = Math.min(760, image.naturalHeight)
  const scale = height / image.naturalHeight
  const width = Math.max(1, Math.round(image.naturalWidth * scale))
  const sourceCanvas = document.createElement('canvas')
  sourceCanvas.width = width
  sourceCanvas.height = height
  const sourceContext = sourceCanvas.getContext('2d', { willReadFrequently: true })!
  sourceContext.fillStyle = '#ffffff'
  sourceContext.fillRect(0, 0, width, height)
  sourceContext.drawImage(image, 0, 0, width, height)
  const original = sourceContext.getImageData(0, 0, width, height)

  const source = cv.matFromImageData(original)
  const gray = new cv.Mat()
  const denoised = new cv.Mat()
  const adaptiveWalls = new cv.Mat()
  const darkCandidates = new cv.Mat()
  const confirmedWalls = new cv.Mat()
  const closedCandidates = new cv.Mat()
  const horizontalLines = new cv.Mat()
  const verticalLines = new cv.Mat()
  const reinforcedWalls = new cv.Mat()
  const kernel = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(3, 3))
  const lineLength = Math.max(7, Math.round(Math.min(width, height) / 90))
  const horizontalKernel = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(lineLength, 1))
  const verticalKernel = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(1, lineLength))
  try {
    cv.cvtColor(source, gray, cv.COLOR_RGBA2GRAY)
    cv.medianBlur(gray, denoised, 3)
    let blockSize = Math.max(21, Math.min(51, Math.round(Math.min(width, height) / 22)))
    if (blockSize % 2 === 0) blockSize += 1
    cv.adaptiveThreshold(denoised, adaptiveWalls, 255, cv.ADAPTIVE_THRESH_GAUSSIAN_C, cv.THRESH_BINARY_INV, blockSize, 7)
    cv.threshold(denoised, darkCandidates, 205, 255, cv.THRESH_BINARY_INV)
    cv.bitwise_and(adaptiveWalls, darkCandidates, confirmedWalls)
    cv.morphologyEx(confirmedWalls, closedCandidates, cv.MORPH_CLOSE, kernel)
    cv.morphologyEx(closedCandidates, horizontalLines, cv.MORPH_OPEN, horizontalKernel)
    cv.morphologyEx(closedCandidates, verticalLines, cv.MORPH_OPEN, verticalKernel)
    cv.bitwise_or(horizontalLines, verticalLines, reinforcedWalls)

    const output = new Uint8ClampedArray(original.data)
    for (let index = 0; index < width * height; index += 1) {
      const offset = index * 4
      const originalTone = Math.max(original.data[offset], original.data[offset + 1], original.data[offset + 2])
      if (reinforcedWalls.data[index] > 0 && originalTone >= 185 && originalTone <= 215) {
        output[offset] = 0
        output[offset + 1] = 0
        output[offset + 2] = 0
      }
    }
    return { data: output, width, height }
  } finally {
    source.delete(); gray.delete(); denoised.delete(); adaptiveWalls.delete(); darkCandidates.delete(); confirmedWalls.delete(); closedCandidates.delete()
    horizontalLines.delete(); verticalLines.delete(); reinforcedWalls.delete(); kernel.delete(); horizontalKernel.delete(); verticalKernel.delete()
  }
}
