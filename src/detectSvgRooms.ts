import type { DetectionFrame } from './opencvPreprocess'
import type { Point } from './types'

const NONE = -1

type Bounds = { left: number; top: number; right: number; bottom: number }
type Region = {
  pixels: number[]
  minX: number
  minY: number
  maxX: number
  maxY: number
  sumX: number
  sumY: number
}

function polygonArea(points: Point[]) {
  let area = 0
  for (let index = 0; index < points.length; index += 1) {
    const next = points[(index + 1) % points.length]
    area += points[index].x * next.y - next.x * points[index].y
  }
  return Math.abs(area) / 2
}

function dilateSquare(mask: Uint8Array, width: number, height: number, radius: number) {
  const horizontal = new Uint8Array(mask.length)
  const result = new Uint8Array(mask.length)
  for (let y = 0; y < height; y += 1) {
    let count = 0
    for (let sample = 0; sample <= radius && sample < width; sample += 1) count += mask[y * width + sample]
    for (let x = 0; x < width; x += 1) {
      horizontal[y * width + x] = Number(count > 0)
      const leaving = x - radius
      const entering = x + radius + 1
      if (leaving >= 0) count -= mask[y * width + leaving]
      if (entering < width) count += mask[y * width + entering]
    }
  }
  for (let x = 0; x < width; x += 1) {
    let count = 0
    for (let sample = 0; sample <= radius && sample < height; sample += 1) count += horizontal[sample * width + x]
    for (let y = 0; y < height; y += 1) {
      result[y * width + x] = Number(count > 0)
      const leaving = y - radius
      const entering = y + radius + 1
      if (leaving >= 0) count -= horizontal[leaving * width + x]
      if (entering < height) count += horizontal[entering * width + x]
    }
  }
  return result
}

function lightBounds(data: Uint8ClampedArray, width: number, height: number): Bounds | null {
  let left = width; let top = height; let right = -1; let bottom = -1
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) {
    const offset = (y * width + x) * 4
    if (data[offset] < 220 || data[offset + 1] < 220 || data[offset + 2] < 220) continue
    left = Math.min(left, x); right = Math.max(right, x); top = Math.min(top, y); bottom = Math.max(bottom, y)
  }
  return right > left && bottom > top ? { left, top, right, bottom } : null
}

function findRegions(barrier: Uint8Array, width: number, height: number, bounds: Bounds, minimumArea: number) {
  const visited = new Uint8Array(barrier.length)
  const stack: number[] = []
  const regions: Region[] = []
  for (let y = bounds.top; y <= bounds.bottom; y += 1) for (let x = bounds.left; x <= bounds.right; x += 1) {
    const start = y * width + x
    if (barrier[start] || visited[start]) continue
    const region: Region = { pixels: [], minX: x, minY: y, maxX: x, maxY: y, sumX: 0, sumY: 0 }
    visited[start] = 1; stack.push(start)
    while (stack.length) {
      const current = stack.pop()!
      const cx = current % width
      const cy = Math.floor(current / width)
      region.pixels.push(current); region.sumX += cx; region.sumY += cy
      region.minX = Math.min(region.minX, cx); region.maxX = Math.max(region.maxX, cx)
      region.minY = Math.min(region.minY, cy); region.maxY = Math.max(region.maxY, cy)
      for (const neighbor of [current - width, current + width, current - 1, current + 1]) {
        if (neighbor < 0 || neighbor >= barrier.length || barrier[neighbor] || visited[neighbor]) continue
        const nx = neighbor % width
        const ny = Math.floor(neighbor / width)
        if (nx < bounds.left || nx > bounds.right || ny < bounds.top || ny > bounds.bottom || Math.abs(nx - cx) > 1) continue
        visited[neighbor] = 1; stack.push(neighbor)
      }
    }
    if (region.pixels.length >= minimumArea) regions.push(region)
  }
  return regions
}

function nearestRegion(point: Point, regions: Region[]) {
  let best = NONE
  let bestDistance = Infinity
  regions.forEach((region, index) => {
    const x = Math.max(region.minX, Math.min(region.maxX, point.x))
    const y = Math.max(region.minY, Math.min(region.maxY, point.y))
    const distance = (x - point.x) ** 2 + (y - point.y) ** 2
    if (distance < bestDistance) { best = index; bestDistance = distance }
  })
  return best
}

function traceContour(labels: Int16Array, width: number, height: number, owner: number) {
  const vertexWidth = width + 1
  const next = new Int32Array(vertexWidth * (height + 1)).fill(NONE)
  const setEdge = (sx: number, sy: number, ex: number, ey: number) => { next[sy * vertexWidth + sx] = ey * vertexWidth + ex }
  const owns = (x: number, y: number) => x >= 0 && y >= 0 && x < width && y < height && labels[y * width + x] === owner
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) {
    if (!owns(x, y)) continue
    if (!owns(x, y - 1)) setEdge(x, y, x + 1, y)
    if (!owns(x + 1, y)) setEdge(x + 1, y, x + 1, y + 1)
    if (!owns(x, y + 1)) setEdge(x + 1, y + 1, x, y + 1)
    if (!owns(x - 1, y)) setEdge(x, y + 1, x, y)
  }
  const visited = new Uint8Array(next.length)
  let best: Point[] = []
  let bestArea = 0
  for (let start = 0; start < next.length; start += 1) {
    if (next[start] === NONE || visited[start]) continue
    const points: Point[] = []
    let current = start
    while (next[current] !== NONE && !visited[current]) {
      visited[current] = 1
      points.push({ x: current % vertexWidth, y: Math.floor(current / vertexWidth) })
      current = next[current]
      if (current === start) break
    }
    if (current !== start) continue
    const area = polygonArea(points)
    if (area > bestArea) { best = points; bestArea = area }
  }
  return best
}

export function normalizeRoomContour(points: Point[]) {
  if (points.length < 3) return points
  const minX = Math.min(...points.map(point => point.x)); const maxX = Math.max(...points.map(point => point.x))
  const minY = Math.min(...points.map(point => point.y)); const maxY = Math.max(...points.map(point => point.y))
  const boundsArea = (maxX - minX) * (maxY - minY)
  if (boundsArea > 0 && polygonArea(points) / boundsArea >= 0.62) {
    return [{ x: minX, y: minY }, { x: maxX, y: minY }, { x: maxX, y: maxY }, { x: minX, y: maxY }]
  }
  const grid = 2
  const snapped = points.map(point => ({ x: Math.round(point.x / grid) * grid, y: Math.round(point.y / grid) * grid }))
  const unique = snapped.filter((point, index) => index === 0 || point.x !== snapped[index - 1].x || point.y !== snapped[index - 1].y)
  let simplified = unique
  let changed = true
  while (changed && simplified.length > 4) {
    changed = false
    simplified = simplified.filter((point, index, polygon) => {
      const previous = polygon[(index - 1 + polygon.length) % polygon.length]
      const next = polygon[(index + 1) % polygon.length]
      const collinear = (previous.x === point.x && point.x === next.x) || (previous.y === point.y && point.y === next.y)
      if (collinear) changed = true
      return !collinear
    })
  }
  return simplified
}

export function detectSvgRoomGroups(frame: DetectionFrame) {
  if (!frame.seeds?.length) throw new Error('В SVG отсутствуют точки помещений или квартир')
  const { data, width, height, seeds } = frame
  const bounds = lightBounds(data, width, height)
  if (!bounds) throw new Error('Не найдена внутренняя область SVG')
  const walls = new Uint8Array(width * height)
  for (let index = 0; index < walls.length; index += 1) {
    const offset = index * 4
    walls[index] = Number(Math.max(data[offset], data[offset + 1], data[offset + 2]) < 120)
  }
  const geometryWalls = frame.geometryWalls ?? walls
  const doorRadius = Math.max(10, Math.min(19, Math.round(Math.min(width, height) * 0.021)))
  const closedWalls = dilateSquare(walls, width, height, doorRadius)
  const planArea = (bounds.right - bounds.left) * (bounds.bottom - bounds.top)
  const regions = findRegions(closedWalls, width, height, bounds, Math.max(35, Math.round(planArea * 0.00016)))
  if (regions.length < seeds.length) throw new Error(`Недостаточно помещений SVG: ${regions.length}`)

  const seededOwners = seeds.map(seed => nearestRegion(seed, regions))
  const seedByOwner = new Map<number, number>()
  seededOwners.forEach((owner, apartmentIndex) => {
    if (owner !== NONE && !seedByOwner.has(owner)) seedByOwner.set(owner, frame.svgSingleApartment ? 0 : apartmentIndex)
  })

  const owners = new Int16Array(width * height).fill(NONE)
  const queue = new Int32Array(width * height)
  let head = 0; let tail = 0
  regions.forEach((region, owner) => region.pixels.forEach(pixel => { owners[pixel] = owner; queue[tail++] = pixel }))
  const adjacency = regions.map(() => new Set<number>())
  const contacts = new Map<string, number[]>()
  const edgeKey = (first: number, second: number) => first < second ? `${first}:${second}` : `${second}:${first}`
  while (head < tail) {
    const current = queue[head++]
    const x = current % width
    for (const neighbor of [current - width, current + width, current - 1, current + 1]) {
      if (neighbor < 0 || neighbor >= owners.length || geometryWalls[neighbor]) continue
      const nx = neighbor % width; const ny = Math.floor(neighbor / width)
      if (nx < bounds.left || nx > bounds.right || ny < bounds.top || ny > bounds.bottom || Math.abs(nx - x) > 1) continue
      if (owners[neighbor] === NONE) { owners[neighbor] = owners[current]; queue[tail++] = neighbor }
      else if (owners[neighbor] !== owners[current]) {
        adjacency[owners[current]].add(owners[neighbor]); adjacency[owners[neighbor]].add(owners[current])
        const key = edgeKey(owners[current], owners[neighbor])
        const samples = contacts.get(key) ?? []
        if (samples.length < 32) samples.push(current)
        contacts.set(key, samples)
      }
    }
  }

  const isHeavyBoundary = (first: number, second: number) => {
    if (!frame.wallClasses) return false
    const samples = contacts.get(edgeKey(first, second)) ?? []
    let partitions = 0
    let heavy = 0
    const radius = doorRadius + 3
    for (const sample of samples) {
      const centerX = sample % width
      const centerY = Math.floor(sample / width)
      for (let y = Math.max(bounds.top, centerY - radius); y <= Math.min(bounds.bottom, centerY + radius); y += 2) {
        for (let x = Math.max(bounds.left, centerX - radius); x <= Math.min(bounds.right, centerX + radius); x += 2) {
          const wallClass = frame.wallClasses[y * width + x]
          if (wallClass === 1) partitions += 1
          else if (wallClass === 2) heavy += 1
        }
      }
    }
    return heavy >= 8 && heavy > partitions * 0.85
  }

  const exterior = new Set<number>()
  regions.forEach((region, owner) => {
    if (!frame.svgSingleApartment && (region.minX <= bounds.left + doorRadius || region.maxX >= bounds.right - doorRadius || region.minY <= bounds.top + doorRadius || region.maxY >= bounds.bottom - doorRadius)) exterior.add(owner)
  })
  const centerX = (bounds.left + bounds.right) / 2; const centerY = (bounds.top + bounds.bottom) / 2
  const planWidth = bounds.right - bounds.left
  const planHeight = bounds.bottom - bounds.top
  const common = new Set<number>()
  if (!frame.svgSingleApartment) {
    let corridorOwner = NONE; let corridorScore = -Infinity
    regions.forEach((region, owner) => {
      if (exterior.has(owner) || seedByOwner.has(owner)) return
      const cx = region.sumX / region.pixels.length; const cy = region.sumY / region.pixels.length
      const centrality = Math.max(0.08, 1.3 - Math.abs(cx - centerX) / planWidth * 1.4 - Math.abs(cy - centerY) / planHeight * 2)
      const score = region.pixels.length * (1 + adjacency[owner].size) * centrality
      if (score > corridorScore) { corridorOwner = owner; corridorScore = score }
    })
    if (corridorOwner === NONE) throw new Error('Не удалось определить общий коридор SVG')
    common.add(corridorOwner)
    regions.forEach((region, owner) => {
      if (exterior.has(owner) || seedByOwner.has(owner)) return
      const cx = region.sumX / region.pixels.length
      const cy = region.sumY / region.pixels.length
      const regionWidth = region.maxX - region.minX + 1
      const regionHeight = region.maxY - region.minY + 1
      const horizontalCorridor = regionWidth / Math.max(1, regionHeight) > 1.7
      const centralBand = Math.abs(cy - centerY) < planHeight * 0.19
      const reachesCenter = Math.abs(cx - centerX) < planWidth * 0.34
      const connectedHall = adjacency[owner].size >= 3
      if (centralBand && reachesCenter && regionWidth > planWidth * 0.055 && (horizontalCorridor || connectedHall)) common.add(owner)
    })
    let expanded = true
    while (expanded) {
      expanded = false
      regions.forEach((region, owner) => {
        if (common.has(owner) || exterior.has(owner) || seedByOwner.has(owner)) return
        const cy = region.sumY / region.pixels.length
        const touchesCommon = [...adjacency[owner]].some(neighbor => common.has(neighbor) && !isHeavyBoundary(owner, neighbor))
        if (touchesCommon && Math.abs(cy - centerY) < planHeight * 0.23 && adjacency[owner].size >= 2) {
          common.add(owner); expanded = true
        }
      })
    }
  }

  const assignment = new Int16Array(regions.length).fill(NONE)
  const ownerQueue: number[] = []
  seedByOwner.forEach((apartmentIndex, owner) => { assignment[owner] = apartmentIndex; ownerQueue.push(owner) })
  for (let cursor = 0; cursor < ownerQueue.length; cursor += 1) {
    const owner = ownerQueue[cursor]
    adjacency[owner].forEach(neighbor => {
      if (assignment[neighbor] !== NONE || common.has(neighbor) || exterior.has(neighbor) || seedByOwner.has(neighbor)) return
      if (isHeavyBoundary(owner, neighbor)) return
      assignment[neighbor] = assignment[owner]
      ownerQueue.push(neighbor)
    })
  }

  const groups = Array.from({ length: frame.svgSingleApartment ? 1 : seeds.length }, (): Point[][] => [])
  const inverseScaleX = frame.width / width
  const inverseScaleY = frame.height / height
  regions.forEach((region, owner) => {
    const apartmentIndex = assignment[owner]
    if (apartmentIndex === NONE || common.has(owner) || exterior.has(owner)) return
    const contour = normalizeRoomContour(traceContour(owners, width, height, owner))
    if (contour.length < 3 || polygonArea(contour) < planArea * 0.00045) return
    groups[apartmentIndex].push(contour.map(point => ({ x: point.x * inverseScaleX, y: point.y * inverseScaleY })))
  })
  return groups
}
