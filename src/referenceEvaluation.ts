import type { Apartment, Point, ProjectFile } from './types'

type Mask = { pixels: Uint8Array; area: number }

function pointInPolygon(point: Point, polygon: Point[]) {
  let inside = false
  for (let current = 0, previous = polygon.length - 1; current < polygon.length; previous = current++) {
    const a = polygon[current]
    const b = polygon[previous]
    if ((a.y > point.y) !== (b.y > point.y) && point.x < ((b.x - a.x) * (point.y - a.y)) / (b.y - a.y) + a.x) inside = !inside
  }
  return inside
}

function rasterizeApartment(apartment: Apartment, imageWidth: number, imageHeight: number, width: number, height: number): Mask {
  const pixels = new Uint8Array(width * height)
  let area = 0
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const point = { x: (x + 0.5) * imageWidth / width, y: (y + 0.5) * imageHeight / height }
      if (!apartment.polygons.some(polygon => pointInPolygon(point, polygon))) continue
      pixels[y * width + x] = 1
      area += 1
    }
  }
  return { pixels, area }
}

function overlap(first: Mask, second: Mask) {
  let intersection = 0
  for (let index = 0; index < first.pixels.length; index += 1) if (first.pixels[index] && second.pixels[index]) intersection += 1
  return { intersection, union: first.area + second.area - intersection }
}

export type ReferenceEvaluation = {
  score: number
  detectedCount: number
  referenceCount: number
  matchedCount: number
}

export function evaluateAgainstReference(apartments: Apartment[], reference: ProjectFile): ReferenceEvaluation {
  const longestSide = Math.max(reference.image.width, reference.image.height)
  const scale = Math.min(1, 240 / longestSide)
  const width = Math.max(1, Math.round(reference.image.width * scale))
  const height = Math.max(1, Math.round(reference.image.height * scale))
  const detectedMasks = apartments.map(apartment => rasterizeApartment(apartment, reference.image.width, reference.image.height, width, height))
  const referenceMasks = reference.apartments.map(apartment => rasterizeApartment(apartment, reference.image.width, reference.image.height, width, height))
  const candidates = detectedMasks.flatMap((detected, detectedIndex) => referenceMasks.map((expected, referenceIndex) => ({
    detectedIndex,
    referenceIndex,
    ...overlap(detected, expected),
  }))).sort((a, b) => b.intersection / Math.max(1, b.union) - a.intersection / Math.max(1, a.union))
  const usedDetected = new Set<number>()
  const usedReference = new Set<number>()
  let totalIntersection = 0
  let totalUnion = 0
  for (const candidate of candidates) {
    if (!candidate.intersection || usedDetected.has(candidate.detectedIndex) || usedReference.has(candidate.referenceIndex)) continue
    usedDetected.add(candidate.detectedIndex)
    usedReference.add(candidate.referenceIndex)
    totalIntersection += candidate.intersection
    totalUnion += candidate.union
  }
  detectedMasks.forEach((mask, index) => { if (!usedDetected.has(index)) totalUnion += mask.area })
  referenceMasks.forEach((mask, index) => { if (!usedReference.has(index)) totalUnion += mask.area })
  return {
    score: totalUnion ? totalIntersection / totalUnion : Number(!apartments.length && !reference.apartments.length),
    detectedCount: apartments.length,
    referenceCount: reference.apartments.length,
    matchedCount: usedDetected.size,
  }
}
