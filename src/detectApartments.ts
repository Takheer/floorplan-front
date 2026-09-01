import type { Apartment, Point } from './types'
import { detectMonochromeRoomGroups, detectMonochromeRooms } from './detectMonochrome'
import type { DetectionFrame } from './opencvPreprocess'
import { detectSvgRoomGroups } from './detectSvgRooms'

type OrangeComponent = { pixels: number[]; minX: number; minY: number; maxX: number; maxY: number }

const UNASSIGNED = -1

function polygonArea(points: Point[]) {
  let area = 0
  for (let index = 0; index < points.length; index += 1) {
    const next = points[(index + 1) % points.length]
    area += points[index].x * next.y - next.x * points[index].y
  }
  return Math.abs(area) / 2
}

function pointInPolygon(point: Point, polygon: Point[]) {
  let inside = false
  for (let index = 0, previous = polygon.length - 1; index < polygon.length; previous = index, index += 1) {
    const first = polygon[index]
    const second = polygon[previous]
    const crosses = (first.y > point.y) !== (second.y > point.y)
      && point.x < (second.x - first.x) * (point.y - first.y) / (second.y - first.y || Number.EPSILON) + first.x
    if (crosses) inside = !inside
  }
  return inside
}

function polygonCenter(points: Point[]) {
  const xs = points.map(point => point.x)
  const ys = points.map(point => point.y)
  return { x: (Math.min(...xs) + Math.max(...xs)) / 2, y: (Math.min(...ys) + Math.max(...ys)) / 2 }
}

function apartmentCenter(apartment: Apartment) {
  const points = apartment.polygons.flat()
  return polygonCenter(points)
}

function overlapScore(room: Point[], apartment: Apartment) {
  const xs = room.map(point => point.x)
  const ys = room.map(point => point.y)
  const left = Math.min(...xs)
  const right = Math.max(...xs)
  const top = Math.min(...ys)
  const bottom = Math.max(...ys)
  let roomSamples = 0
  let overlappingSamples = 0
  for (let row = 1; row <= 7; row += 1) {
    for (let column = 1; column <= 7; column += 1) {
      const point = { x: left + (right - left) * column / 8, y: top + (bottom - top) * row / 8 }
      if (!pointInPolygon(point, room)) continue
      roomSamples += 1
      if (apartment.polygons.some(polygon => pointInPolygon(point, polygon))) overlappingSamples += 1
    }
  }
  return roomSamples ? overlappingSamples / roomSamples : 0
}

export function groupNeuralRoomsByClassicApartments(rooms: Point[][], classicApartments: Apartment[]) {
  if (rooms.length < 2 || classicApartments.length < 2) throw new Error('Недостаточно данных для сборки нейросетевых помещений')
  const assigned = classicApartments.map(() => [] as Point[][])
  const centers = classicApartments.map(apartmentCenter)
  rooms.forEach(room => {
    const roomCenter = polygonCenter(room)
    let bestApartment = 0
    let bestOverlap = -1
    let bestDistance = Infinity
    classicApartments.forEach((apartment, apartmentIndex) => {
      const overlap = overlapScore(room, apartment)
      const distance = Math.hypot(roomCenter.x - centers[apartmentIndex].x, roomCenter.y - centers[apartmentIndex].y)
      if (overlap > bestOverlap || (overlap === bestOverlap && distance < bestDistance)) {
        bestApartment = apartmentIndex
        bestOverlap = overlap
        bestDistance = distance
      }
    })
    assigned[bestApartment].push(room)
  })
  return classicApartments.map((apartment, index) => ({
    ...apartment,
    polygons: assigned[index].length ? assigned[index] : apartment.polygons,
  }))
}

function rectangleFromBounds(points: Point[]) {
  const xs = points.map(point => point.x)
  const ys = points.map(point => point.y)
  const minX = Math.min(...xs)
  const maxX = Math.max(...xs)
  const minY = Math.min(...ys)
  const maxY = Math.max(...ys)
  return [
    { x: minX, y: minY },
    { x: maxX, y: minY },
    { x: maxX, y: maxY },
    { x: minX, y: maxY },
  ]
}

export function rectangularizeNearRectangle(points: Point[]) {
  if (points.length < 4) return points
  const xs = points.map(point => point.x)
  const ys = points.map(point => point.y)
  const minX = Math.min(...xs)
  const maxX = Math.max(...xs)
  const minY = Math.min(...ys)
  const maxY = Math.max(...ys)
  const width = maxX - minX
  const height = maxY - minY
  const boundsArea = width * height
  if (width < 8 || height < 8 || boundsArea <= 0) return points
  const fillRatio = polygonArea(points) / boundsArea

  let totalLength = 0
  let orthogonalLength = 0
  let diagonalEdges = 0
  const axisTolerance = Math.max(2, Math.min(width, height) * 0.018)
  points.forEach((point, index) => {
    const next = points[(index + 1) % points.length]
    const dx = Math.abs(next.x - point.x)
    const dy = Math.abs(next.y - point.y)
    const length = Math.hypot(dx, dy)
    totalLength += length
    if (dx <= axisTolerance || dy <= axisTolerance) orthogonalLength += length
    else diagonalEdges += 1
  })
  if (!totalLength) return points
  const orthogonalRatio = orthogonalLength / totalLength
  // A deep notch is accepted only when its curved/diagonal boundary looks like
  // a door leaf. Fully orthogonal deep notches are genuine L-shaped geometry.
  if (diagonalEdges === 0 && (fillRatio < 0.78 || orthogonalRatio < 0.72)) return points
  return rectangleFromBounds(points)
}

function perpendicularDistance(point: Point, start: Point, end: Point) {
  const dx = end.x - start.x
  const dy = end.y - start.y
  if (dx === 0 && dy === 0) return Math.hypot(point.x - start.x, point.y - start.y)
  return Math.abs(dy * point.x - dx * point.y + end.x * start.y - end.y * start.x) / Math.hypot(dx, dy)
}

function simplifyOpen(points: Point[], tolerance: number): Point[] {
  if (points.length <= 2) return points
  let maxDistance = 0
  let split = 0
  for (let index = 1; index < points.length - 1; index += 1) {
    const distance = perpendicularDistance(points[index], points[0], points.at(-1)!)
    if (distance > maxDistance) { maxDistance = distance; split = index }
  }
  if (maxDistance <= tolerance) return [points[0], points.at(-1)!]
  return [...simplifyOpen(points.slice(0, split + 1), tolerance).slice(0, -1), ...simplifyOpen(points.slice(split), tolerance)]
}

function simplifyClosed(points: Point[], tolerance: number) {
  if (points.length < 8) return points
  let left = 0
  let right = 0
  points.forEach((point, index) => {
    if (point.x < points[left].x) left = index
    if (point.x > points[right].x) right = index
  })
  if (left > right) [left, right] = [right, left]
  const firstHalf = simplifyOpen(points.slice(left, right + 1), tolerance)
  const secondHalf = simplifyOpen([...points.slice(right), ...points.slice(0, left + 1)], tolerance)
  return [...firstHalf.slice(0, -1), ...secondHalf.slice(0, -1)]
}

function traceContours(labels: Int16Array, width: number, height: number, owner: number): Point[][] {
  const vertexWidth = width + 1
  const next = new Int32Array(vertexWidth * (height + 1)).fill(UNASSIGNED)
  const setEdge = (sx: number, sy: number, ex: number, ey: number) => { next[sy * vertexWidth + sx] = ey * vertexWidth + ex }
  const isOwner = (x: number, y: number) => x >= 0 && y >= 0 && x < width && y < height && labels[y * width + x] === owner

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (!isOwner(x, y)) continue
      if (!isOwner(x, y - 1)) setEdge(x, y, x + 1, y)
      if (!isOwner(x + 1, y)) setEdge(x + 1, y, x + 1, y + 1)
      if (!isOwner(x, y + 1)) setEdge(x + 1, y + 1, x, y + 1)
      if (!isOwner(x - 1, y)) setEdge(x, y + 1, x, y)
    }
  }

  const visited = new Uint8Array(next.length)
  const contours: Point[][] = []
  for (let start = 0; start < next.length; start += 1) {
    if (next[start] === UNASSIGNED || visited[start]) continue
    const points: Point[] = []
    let current = start
    while (next[current] !== UNASSIGNED && !visited[current]) {
      visited[current] = 1
      points.push({ x: current % vertexWidth, y: Math.floor(current / vertexWidth) })
      current = next[current]
      if (current === start) break
    }
    if (current !== start || points.length < 4) continue
    contours.push(points)
  }
  return contours.sort((a, b) => polygonArea(b) - polygonArea(a))
}

function findOrangeComponents(data: Uint8ClampedArray, width: number, height: number) {
  const orange = new Uint8Array(width * height)
  for (let index = 0; index < orange.length; index += 1) {
    const offset = index * 4
    const [r, g, b] = [data[offset], data[offset + 1], data[offset + 2]]
    orange[index] = Number(r > 205 && g > 65 && g < 190 && b < 110 && r - g > 55)
  }
  const visited = new Uint8Array(orange.length)
  const components: OrangeComponent[] = []
  const stack: number[] = []
  for (let start = 0; start < orange.length; start += 1) {
    if (!orange[start] || visited[start]) continue
    const component: OrangeComponent = { pixels: [], minX: width, minY: height, maxX: 0, maxY: 0 }
    stack.push(start)
    visited[start] = 1
    while (stack.length) {
      const current = stack.pop()!
      const x = current % width
      const y = Math.floor(current / width)
      component.pixels.push(current)
      component.minX = Math.min(component.minX, x); component.maxX = Math.max(component.maxX, x)
      component.minY = Math.min(component.minY, y); component.maxY = Math.max(component.maxY, y)
      const neighbors = [current - 1, current + 1, current - width, current + width]
      for (const neighbor of neighbors) {
        if (neighbor < 0 || neighbor >= orange.length || visited[neighbor] || !orange[neighbor]) continue
        const nx = neighbor % width
        if (Math.abs(nx - x) > 1) continue
        visited[neighbor] = 1
        stack.push(neighbor)
      }
    }
    const componentWidth = component.maxX - component.minX + 1
    const componentHeight = component.maxY - component.minY + 1
    if (component.pixels.length > 30 && componentWidth > 8 && componentHeight > 8) components.push(component)
  }
  return components.sort((a, b) => a.minY - b.minY || a.minX - b.minX)
}

function nearestComponentPixel(component: OrangeComponent, width: number) {
  const centerX = (component.minX + component.maxX) / 2
  const centerY = (component.minY + component.maxY) / 2
  return component.pixels.reduce((best, pixel) => {
    const x = pixel % width
    const y = Math.floor(pixel / width)
    const bestX = best % width
    const bestY = Math.floor(best / width)
    return (x - centerX) ** 2 + (y - centerY) ** 2 < (bestX - centerX) ** 2 + (bestY - centerY) ** 2 ? pixel : best
  })
}

function dilate(mask: Uint8Array, width: number, height: number, radius: number) {
  const result = new Uint8Array(mask.length)
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (!mask[y * width + x]) continue
      for (let dy = -radius; dy <= radius; dy += 1) {
        const ny = y + dy
        if (ny < 0 || ny >= height) continue
        for (let dx = -radius; dx <= radius; dx += 1) {
          const nx = x + dx
          if (nx >= 0 && nx < width) result[ny * width + nx] = 1
        }
      }
    }
  }
  return result
}

function findExterior(barrier: Uint8Array, width: number, height: number) {
  const exterior = new Uint8Array(barrier.length)
  const queue = new Int32Array(barrier.length)
  let head = 0
  let tail = 0
  const add = (index: number) => {
    if (index < 0 || index >= barrier.length || barrier[index] || exterior[index]) return
    exterior[index] = 1
    queue[tail++] = index
  }
  for (let x = 0; x < width; x += 1) { add(x); add((height - 1) * width + x) }
  for (let y = 0; y < height; y += 1) { add(y * width); add(y * width + width - 1) }
  while (head < tail) {
    const current = queue[head++]
    const x = current % width
    const neighbors = [current - width, current + width, current - 1, current + 1]
    for (const neighbor of neighbors) {
      if ((neighbor === current - 1 || neighbor === current + 1) && Math.abs(neighbor % width - x) !== 1) continue
      add(neighbor)
    }
  }
  return exterior
}

function findCommonSpaceComponents(barrier: Uint8Array, exterior: Uint8Array, width: number, height: number) {
  const visited = new Uint8Array(barrier.length)
  const stack: number[] = []
  const candidates: Array<{ pixels: number[]; score: number }> = []
  for (let start = 0; start < barrier.length; start += 1) {
    if (barrier[start] || exterior[start] || visited[start]) continue
    const pixels: number[] = []
    let centralPixels = 0
    let sumX = 0
    let sumY = 0
    stack.push(start)
    visited[start] = 1
    while (stack.length) {
      const current = stack.pop()!
      const x = current % width
      const y = Math.floor(current / width)
      pixels.push(current)
      sumX += x; sumY += y
      if (x > width * 0.34 && x < width * 0.66 && y < height * 0.79) centralPixels += 1
      const neighbors = [current - width, current + width, current - 1, current + 1]
      for (const neighbor of neighbors) {
        if (neighbor < 0 || neighbor >= barrier.length || barrier[neighbor] || exterior[neighbor] || visited[neighbor]) continue
        if ((neighbor === current - 1 || neighbor === current + 1) && Math.abs(neighbor % width - x) !== 1) continue
        visited[neighbor] = 1
        stack.push(neighbor)
      }
    }
    if (pixels.length < width * height * 0.001) continue
    const centerX = sumX / pixels.length / width
    const centerY = sumY / pixels.length / height
    const centralRatio = centralPixels / pixels.length
    if (centerX > 0.33 && centerX < 0.67 && centerY < 0.79 && centralRatio > 0.22) {
      candidates.push({ pixels, score: pixels.length * (1 + centralRatio * 3) })
    }
  }
  return candidates.sort((a, b) => b.score - a.score).slice(0, 8).flatMap(candidate => candidate.pixels)
}

function interpolateBounds(values: Int32Array, fallback: number) {
  const result = new Int32Array(values)
  let last = UNASSIGNED
  for (let index = 0; index < result.length; index += 1) {
    if (result[index] !== UNASSIGNED) last = result[index]
    else if (last !== UNASSIGNED) result[index] = last
  }
  last = UNASSIGNED
  for (let index = result.length - 1; index >= 0; index -= 1) {
    if (values[index] !== UNASSIGNED) last = values[index]
    else if (last !== UNASSIGNED && result[index] === UNASSIGNED) result[index] = last
    else if (last !== UNASSIGNED && values[index] === UNASSIGNED) result[index] = Math.round((result[index] + last) / 2)
  }
  for (let index = 0; index < result.length; index += 1) if (result[index] === UNASSIGNED) result[index] = fallback
  const smoothed = new Int32Array(result.length)
  for (let index = 0; index < result.length; index += 1) {
    const window: number[] = []
    for (let offset = -4; offset <= 4; offset += 1) {
      const sample = index + offset
      if (sample >= 0 && sample < result.length) window.push(result[sample])
    }
    window.sort((a, b) => a - b)
    smoothed[index] = window[Math.floor(window.length / 2)]
  }
  return smoothed
}

function findFacadeInterior(walls: Uint8Array, width: number, height: number) {
  const left = new Int32Array(height).fill(UNASSIGNED)
  const right = new Int32Array(height).fill(UNASSIGNED)
  const top = new Int32Array(width).fill(UNASSIGNED)
  const bottom = new Int32Array(width).fill(UNASSIGNED)

  const rowRuns = (y: number) => {
    const runs: Array<[number, number]> = []
    let start = UNASSIGNED
    for (let x = 0; x <= width; x += 1) {
      const dark = x < width && walls[y * width + x]
      if (dark && start === UNASSIGNED) start = x
      if (!dark && start !== UNASSIGNED) {
        if (x - start >= 2) runs.push([start, x - 1])
        start = UNASSIGNED
      }
    }
    return runs
  }
  for (let y = 0; y < height; y += 1) {
    const runs = rowRuns(y)
    const leftRun = runs.find(([, end]) => end < width * 0.45)
    const rightRun = [...runs].reverse().find(([start]) => start > width * 0.55)
    if (leftRun) left[y] = leftRun[1] + 2
    if (rightRun) right[y] = rightRun[0] - 2
  }

  for (let x = 0; x < width; x += 1) {
    const runs: Array<[number, number]> = []
    let start = UNASSIGNED
    for (let y = 0; y <= height; y += 1) {
      const dark = y < height && walls[y * width + x]
      if (dark && start === UNASSIGNED) start = y
      if (!dark && start !== UNASSIGNED) {
        if (y - start >= 2) runs.push([start, y - 1])
        start = UNASSIGNED
      }
    }
    const topRun = runs.find(([, end]) => end < height * 0.45)
    const bottomRun = [...runs].reverse().find(([runStart]) => runStart > height * 0.55)
    if (topRun) top[x] = topRun[1] + 2
    if (bottomRun) bottom[x] = bottomRun[0] - 2
  }

  const safeLeft = interpolateBounds(left, 1)
  const safeRight = interpolateBounds(right, width - 2)
  const safeTop = interpolateBounds(top, 1)
  const safeBottom = interpolateBounds(bottom, height - 2)
  const interior = new Uint8Array(width * height)
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      interior[y * width + x] = Number(x >= safeLeft[y] && x <= safeRight[y] && y >= safeTop[x] && y <= safeBottom[x])
    }
  }
  return interior
}

export function detectApartments(image: HTMLImageElement, preparedFrame?: DetectionFrame): Apartment[] {
  const analysisHeight = Math.min(760, image.naturalHeight)
  const scale = analysisHeight / image.naturalHeight
  const width = Math.max(1, Math.round(image.naturalWidth * scale))
  const height = Math.max(1, Math.round(image.naturalHeight * scale))
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext('2d', { willReadFrequently: true })!
  context.fillStyle = '#ffffff'
  context.fillRect(0, 0, width, height)
  context.drawImage(image, 0, 0, width, height)
  const pixels = context.getImageData(0, 0, width, height).data
  const analysisPixels = preparedFrame && preparedFrame.width === width && preparedFrame.height === height ? preparedFrame.data : pixels
  if (preparedFrame?.svgApartmentOutlines?.length) {
    const inverseScale = 1 / scale
    const tolerance = Math.max(3, Math.min(image.naturalWidth, image.naturalHeight) * 0.003)
    return preparedFrame.svgApartmentOutlines.map((outline, owner) => {
      const scaled = outline.map(point => ({ x: point.x * inverseScale, y: point.y * inverseScale }))
      const polygon = rectangularizeNearRectangle(simplifyClosed(scaled, tolerance))
        .map(point => ({ x: Math.round(point.x), y: Math.round(point.y) }))
      return {
        id: `apartment-detected-${crypto.randomUUID()}`,
        name: `Квартира ${owner + 1}`,
        color: '#A0DFFE',
        opacity: 1,
        visible: false,
        polygons: [polygon],
      }
    })
  }
  if (preparedFrame?.seeds && preparedFrame.seeds.length >= 2) {
    const groups = detectSvgRoomGroups(preparedFrame)
    const inverseScale = 1 / scale
    const usableGroups = groups.filter(group => group.length > 0)
    if (usableGroups.length < (preparedFrame.svgSingleApartment ? 1 : 2)) throw new Error('Не удалось собрать помещения SVG в квартиры')
    return usableGroups.map((polygons, owner) => ({
      id: `apartment-detected-${crypto.randomUUID()}`,
      name: `Квартира ${owner + 1}`,
      color: '#A0DFFE',
      opacity: 1,
      visible: false,
      polygons: polygons.map(polygon => polygon.map(point => ({ x: Math.round(point.x * inverseScale), y: Math.round(point.y * inverseScale) }))),
    }))
  }
  if (preparedFrame?.neuralWalls) {
    const inverseScale = 1 / scale
    const roomContours = detectMonochromeRooms(analysisPixels, width, height)
    const rooms = roomContours
      .map(polygon => polygon.map(point => ({ x: Math.round(point.x * inverseScale), y: Math.round(point.y * inverseScale) })))
    try {
      const classicApartments = detectApartments(image)
      return groupNeuralRoomsByClassicApartments(rooms, classicApartments)
    } catch {
      // Some plans have several disconnected common zones or no reliably
      // detectable corridor. In that case, group the neural wall regions by
      // wall hierarchy alone instead of discarding the complete mask.
      let groups: Point[][][]
      try {
        groups = detectMonochromeRoomGroups(analysisPixels, width, height, {
          requireCommonSpaceContact: false,
          neuralWalls: true,
        })
      } catch {
        // Preserve useful room contours when apartment grouping is ambiguous.
        // The user can merge these regions with the existing room-check tool.
        groups = roomContours.map(room => [room])
      }
      if (!groups.length) throw new Error('Нейросеть не нашла замкнутых помещений')
      return groups.map((polygons, owner) => ({
        id: `apartment-detected-${crypto.randomUUID()}`,
        name: polygons.length > 1 ? `Группа помещений ${owner + 1}` : `Помещение ${owner + 1}`,
        color: '#A0DFFE',
        opacity: 1,
        visible: false,
        polygons: polygons.map(polygon => polygon.map(point => ({
          x: Math.round(point.x * inverseScale),
          y: Math.round(point.y * inverseScale),
        }))),
      }))
    }
  }
  let components = findOrangeComponents(pixels, width, height)
  if (components.length < 2 && preparedFrame?.seeds && preparedFrame.seeds.length >= 2) {
    components = preparedFrame.seeds.map(point => {
      const x = Math.max(0, Math.min(width - 1, Math.round(point.x)))
      const y = Math.max(0, Math.min(height - 1, Math.round(point.y)))
      return { pixels: [y * width + x], minX: x, minY: y, maxX: x, maxY: y }
    })
  }
  if (components.length < 2) {
    const groups = detectMonochromeRoomGroups(analysisPixels, width, height, {
      requireCommonSpaceContact: !preparedFrame?.neuralWalls,
    })
    if (groups.length < 2) throw new Error('Не удалось уверенно разделить план на квартиры. Используйте ручную разметку.')
    const inverseScale = 1 / scale
    return groups.map((polygons, owner) => ({
      id: `apartment-detected-${crypto.randomUUID()}`,
      name: `Квартира ${owner + 1}`,
      color: '#A0DFFE',
      opacity: 1,
      visible: false,
      polygons: polygons.map(polygon => polygon.map(point => ({ x: Math.round(point.x * inverseScale), y: Math.round(point.y * inverseScale) }))),
    }))
  }

  const walls = new Uint8Array(width * height)
  const wallPixels = preparedFrame?.seeds ? analysisPixels : pixels
  for (let index = 0; index < walls.length; index += 1) {
    const offset = index * 4
    walls[index] = Number(wallPixels[offset] < 105 && wallPixels[offset + 1] < 105 && wallPixels[offset + 2] < 105)
  }
  const closedStructuralWalls = dilate(walls, width, height, 2)
  const exterior = findExterior(closedStructuralWalls, width, height)
  const closedRooms = preparedFrame?.seeds
    ? dilate(walls, width, height, Math.max(13, Math.min(23, Math.round(Math.min(width, height) * 0.023))))
    : closedStructuralWalls
  const closedExterior = preparedFrame?.seeds ? findExterior(closedRooms, width, height) : exterior
  const commonSpace = findCommonSpaceComponents(closedRooms, closedExterior, width, height)
  const facadeInterior = findFacadeInterior(walls, width, height)

  const corridorOwner = components.length
  const outsideOwner = components.length + 1
  const labels = new Int16Array(width * height).fill(UNASSIGNED)
  const queue = new Int32Array(width * height)
  let head = 0
  let tail = 0
  const addSeed = (pixel: number, owner: number) => {
    if (pixel < 0 || pixel >= labels.length || walls[pixel] || labels[pixel] !== UNASSIGNED) return
    labels[pixel] = owner
    queue[tail++] = pixel
  }

  const nearestOpenSeed = (pixel: number) => {
    if (!walls[pixel]) return pixel
    const centerX = pixel % width
    const centerY = Math.floor(pixel / width)
    for (let radius = 1; radius <= 36; radius += 1) {
      for (let dy = -radius; dy <= radius; dy += 1) {
        for (const dx of [-radius, radius]) {
          const x = centerX + dx
          const y = centerY + dy
          if (x >= 0 && x < width && y >= 0 && y < height && !walls[y * width + x]) return y * width + x
        }
      }
      for (let dx = -radius + 1; dx < radius; dx += 1) {
        for (const dy of [-radius, radius]) {
          const x = centerX + dx
          const y = centerY + dy
          if (x >= 0 && x < width && y >= 0 && y < height && !walls[y * width + x]) return y * width + x
        }
      }
    }
    return pixel
  }

  components.forEach((component, owner) => addSeed(nearestOpenSeed(nearestComponentPixel(component, width)), owner))
  if (preparedFrame?.seeds) {
    const centerX = Math.round(width / 2)
    const centerY = Math.round(height / 2)
    const step = Math.max(64, Math.round(Math.min(width, height) / 6))
    for (let x = Math.round(width * 0.06); x < width * 0.94; x += step) addSeed(nearestOpenSeed(centerY * width + x), corridorOwner)
    for (let y = Math.round(height * 0.12); y < height * 0.88; y += step) addSeed(nearestOpenSeed(y * width + centerX), corridorOwner)
  } else if (commonSpace.length) {
    const portraitPlan = height > width * 1.15
    const centerX = width / 2
    const centerY = height / 2
    const corridorHalfWidth = width * 0.075
    const corridorHalfHeight = height * 0.075
    commonSpace.forEach(pixel => {
      const x = pixel % width
      const y = Math.floor(pixel / width)
      const onCorridorAxis = portraitPlan
        ? Math.abs(x - centerX) <= corridorHalfWidth && y < height * 0.82
        : Math.abs(y - centerY) <= corridorHalfHeight
      if (onCorridorAxis) addSeed(pixel, corridorOwner)
    })
  }
  if (!preparedFrame?.seeds && !commonSpace.length) {
    for (let y = Math.round(height * 0.04); y < height * 0.76; y += 8) addSeed(y * width + Math.round(width * 0.5), corridorOwner)
  }
  for (let x = 0; x < width; x += 1) {
    addSeed(x, outsideOwner)
    addSeed((height - 1) * width + x, outsideOwner)
  }
  for (let y = 0; y < height; y += 1) {
    addSeed(y * width, outsideOwner)
    addSeed(y * width + width - 1, outsideOwner)
  }

  while (head < tail) {
    const current = queue[head++]
    const x = current % width
    const neighbors = [current - width, current + width, current - 1, current + 1]
    for (const neighbor of neighbors) {
      if (neighbor < 0 || neighbor >= labels.length || labels[neighbor] !== UNASSIGNED || walls[neighbor]) continue
      if ((neighbor === current - 1 || neighbor === current + 1) && Math.abs(neighbor % width - x) !== 1) continue
      labels[neighbor] = labels[current]
      queue[tail++] = neighbor
    }
  }

  head = 0
  tail = 0
  for (let index = 0; index < labels.length; index += 1) if (labels[index] !== UNASSIGNED) queue[tail++] = index
  while (head < tail) {
    const current = queue[head++]
    const x = current % width
    const neighbors = [current - width, current + width, current - 1, current + 1]
    for (const neighbor of neighbors) {
      if (neighbor < 0 || neighbor >= labels.length || labels[neighbor] !== UNASSIGNED) continue
      if ((neighbor === current - 1 || neighbor === current + 1) && Math.abs(neighbor % width - x) !== 1) continue
      labels[neighbor] = labels[current]
      queue[tail++] = neighbor
    }
  }
  if (!preparedFrame?.seeds) {
    for (let index = 0; index < exterior.length; index += 1) {
      if (exterior[index] || !facadeInterior[index]) labels[index] = outsideOwner
    }
  }

  const smoothed = new Int16Array(labels)
  for (let y = 1; y < height - 1; y += 1) {
    for (let x = 1; x < width - 1; x += 1) {
      const index = y * width + x
      const counts = new Map<number, number>()
      for (let dy = -1; dy <= 1; dy += 1) for (let dx = -1; dx <= 1; dx += 1) {
        const value = labels[index + dy * width + dx]
        counts.set(value, (counts.get(value) ?? 0) + 1)
      }
      let best = labels[index]
      let bestCount = 0
      counts.forEach((count, value) => { if (count > bestCount) { best = value; bestCount = count } })
      if (bestCount >= 6) smoothed[index] = best
    }
  }

  const inverseScale = 1 / scale
  return components.map((_, owner) => {
    const polygons = traceContours(smoothed, width, height, owner)
      .map(contour => {
        const simplified = simplifyClosed(contour, Math.max(4, Math.min(width, height) * 0.0055))
        const normalized = preparedFrame?.seeds ? rectangleFromBounds(simplified) : rectangularizeNearRectangle(simplified)
        return normalized.map(point => ({ x: Math.round(point.x * inverseScale), y: Math.round(point.y * inverseScale) }))
      })
      .filter(contour => contour.length >= 3 && polygonArea(contour) >= image.naturalWidth * image.naturalHeight * 0.00035)
    const totalPolygonArea = polygons.reduce((sum, polygon) => sum + polygonArea(polygon), 0)
    if (!polygons.length || totalPolygonArea < image.naturalWidth * image.naturalHeight * 0.002) {
      let ownedPixels = 0
      for (let index = 0; index < smoothed.length; index += 1) if (smoothed[index] === owner) ownedPixels += 1
      const seed = components[owner]
      throw new Error(`Не удалось уверенно определить квартиру ${owner + 1}: метка ${seed.minX},${seed.minY}; пикселей ${ownedPixels}`)
    }
    return {
      id: `apartment-detected-${crypto.randomUUID()}`,
      name: `Квартира ${owner + 1}`,
      color: '#A0DFFE',
      opacity: 1,
      visible: false,
      polygons,
    }
  })
}
