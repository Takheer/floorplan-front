import type { Point } from './types'
import { normalizeRoomContour } from './detectSvgRooms'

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
  const first = simplifyOpen(points.slice(left, right + 1), tolerance)
  const second = simplifyOpen([...points.slice(right), ...points.slice(0, left + 1)], tolerance)
  return [...first.slice(0, -1), ...second.slice(0, -1)]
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

export function classifyStructuralWallPixels(walls: Uint8Array, width: number, height: number) {
  const horizontalRuns = new Uint16Array(walls.length)
  const verticalRuns = new Uint16Array(walls.length)
  for (let y = 0; y < height; y += 1) {
    let start = 0
    while (start < width) {
      while (start < width && !walls[y * width + start]) start += 1
      let end = start
      while (end < width && walls[y * width + end]) end += 1
      const length = end - start
      for (let x = start; x < end; x += 1) horizontalRuns[y * width + x] = length
      start = end
    }
  }
  for (let x = 0; x < width; x += 1) {
    let start = 0
    while (start < height) {
      while (start < height && !walls[start * width + x]) start += 1
      let end = start
      while (end < height && walls[end * width + x]) end += 1
      const length = end - start
      for (let y = start; y < end; y += 1) verticalRuns[y * width + x] = length
      start = end
    }
  }

  // A wall is long in one direction, but its shorter run describes its
  // thickness. Text, furniture and door arcs normally have much thinner runs.
  const thicknessThreshold = Math.max(4, Math.min(14, Math.round(Math.min(width, height) * 0.0105)))
  const core = new Uint8Array(walls.length)
  const thickness = new Uint16Array(walls.length)
  for (let index = 0; index < walls.length; index += 1) {
    if (!walls[index]) continue
    thickness[index] = Math.min(horizontalRuns[index], verticalRuns[index])
    if (thickness[index] >= thicknessThreshold) core[index] = 1
  }
  return {
    mask: dilateSquare(core, width, height, 1),
    thickness,
    thicknessThreshold,
  }
}

function findLightBounds(data: Uint8ClampedArray, width: number, height: number): Bounds | null {
  let left = width
  let top = height
  let right = -1
  let bottom = -1
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const offset = (y * width + x) * 4
      if (data[offset] < 205 || data[offset + 1] < 205 || data[offset + 2] < 205) continue
      left = Math.min(left, x); right = Math.max(right, x)
      top = Math.min(top, y); bottom = Math.max(bottom, y)
    }
  }
  return right > left && bottom > top ? { left, top, right, bottom } : null
}

function findRegions(barrier: Uint8Array, width: number, height: number, bounds: Bounds, minimumArea: number) {
  const visited = new Uint8Array(barrier.length)
  const stack: number[] = []
  const regions: Region[] = []
  for (let y = bounds.top; y <= bounds.bottom; y += 1) {
    for (let x = bounds.left; x <= bounds.right; x += 1) {
      const start = y * width + x
      if (barrier[start] || visited[start]) continue
      const region: Region = { pixels: [], minX: x, minY: y, maxX: x, maxY: y, sumX: 0, sumY: 0 }
      visited[start] = 1
      stack.push(start)
      while (stack.length) {
        const current = stack.pop()!
        const cx = current % width
        const cy = Math.floor(current / width)
        region.pixels.push(current)
        region.sumX += cx; region.sumY += cy
        region.minX = Math.min(region.minX, cx); region.maxX = Math.max(region.maxX, cx)
        region.minY = Math.min(region.minY, cy); region.maxY = Math.max(region.maxY, cy)
        const neighbors = [current - width, current + width, current - 1, current + 1]
        for (const neighbor of neighbors) {
          if (neighbor < 0 || neighbor >= barrier.length || barrier[neighbor] || visited[neighbor]) continue
          const nx = neighbor % width
          const ny = Math.floor(neighbor / width)
          if (nx < bounds.left || nx > bounds.right || ny < bounds.top || ny > bounds.bottom || Math.abs(nx - cx) > 1) continue
          visited[neighbor] = 1
          stack.push(neighbor)
        }
      }
      if (region.pixels.length >= minimumArea) regions.push(region)
    }
  }
  return regions
}

function findExteriorFromBounds(barrier: Uint8Array, width: number, height: number, bounds: Bounds) {
  const exterior = new Uint8Array(barrier.length)
  const queue = new Int32Array(barrier.length)
  let head = 0
  let tail = 0
  const add = (x: number, y: number) => {
    const index = y * width + x
    if (barrier[index] || exterior[index]) return
    exterior[index] = 1
    queue[tail++] = index
  }
  for (let x = bounds.left; x <= bounds.right; x += 1) { add(x, bounds.top); add(x, bounds.bottom) }
  for (let y = bounds.top; y <= bounds.bottom; y += 1) { add(bounds.left, y); add(bounds.right, y) }
  while (head < tail) {
    const current = queue[head++]
    const x = current % width
    for (const neighbor of [current - width, current + width, current - 1, current + 1]) {
      if (neighbor < 0 || neighbor >= barrier.length || barrier[neighbor] || exterior[neighbor]) continue
      const nx = neighbor % width
      const ny = Math.floor(neighbor / width)
      if (nx < bounds.left || nx > bounds.right || ny < bounds.top || ny > bounds.bottom || Math.abs(nx - x) > 1) continue
      exterior[neighbor] = 1
      queue[tail++] = neighbor
    }
  }
  return exterior
}

function traceContour(labels: Int16Array, width: number, height: number, owner: number) {
  const vertexWidth = width + 1
  const next = new Int32Array(vertexWidth * (height + 1)).fill(NONE)
  const setEdge = (sx: number, sy: number, ex: number, ey: number) => { next[sy * vertexWidth + sx] = ey * vertexWidth + ex }
  const owns = (x: number, y: number) => x >= 0 && y >= 0 && x < width && y < height && labels[y * width + x] === owner
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (!owns(x, y)) continue
      if (!owns(x, y - 1)) setEdge(x, y, x + 1, y)
      if (!owns(x + 1, y)) setEdge(x + 1, y, x + 1, y + 1)
      if (!owns(x, y + 1)) setEdge(x + 1, y + 1, x, y + 1)
      if (!owns(x - 1, y)) setEdge(x, y + 1, x, y)
    }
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
    if (area > bestArea) { bestArea = area; best = points }
  }
  return best
}

type MonochromePlanOptions = {
  requireCommonSpaceContact?: boolean
  individualRooms?: boolean
  neuralWalls?: boolean
}

function analyzeMonochromePlan(data: Uint8ClampedArray, width: number, height: number, options: MonochromePlanOptions = {}) {
  const bounds = findLightBounds(data, width, height)
  if (!bounds) throw new Error('Не найдена светлая область плана')
  const strongWalls = new Uint8Array(width * height)
  const boundaryLines = new Uint8Array(width * height)
  for (let index = 0; index < strongWalls.length; index += 1) {
    const offset = index * 4
    const darkest = Math.max(data[offset], data[offset + 1], data[offset + 2])
    strongWalls[index] = Number(darkest < 105)
    boundaryLines[index] = Number(darkest < 185)
  }

  const doorRadius = options.neuralWalls
    ? Math.max(22, Math.min(36, Math.round(Math.min(width, height) * 0.036)))
    : Math.max(13, Math.min(23, Math.round(Math.min(width, height) * 0.023)))
  const wallHierarchy = classifyStructuralWallPixels(boundaryLines, width, height)
  const structuralWalls = wallHierarchy.mask
  const closedDoors = dilateSquare(strongWalls, width, height, doorRadius)
  const preservedThinBoundaries = dilateSquare(boundaryLines, width, height, 2)
  const preciseExterior = findExteriorFromBounds(preservedThinBoundaries, width, height, bounds)
  const exteriorNeighborhood = dilateSquare(preciseExterior, width, height, 3)
  for (let index = 0; index < structuralWalls.length; index += 1) {
    if (preservedThinBoundaries[index] && exteriorNeighborhood[index]) structuralWalls[index] = 1
  }
  const minimumCore = Math.max(45, Math.round((bounds.right - bounds.left) * (bounds.bottom - bounds.top) * 0.00022))
  const regions = findRegions(closedDoors, width, height, bounds, minimumCore)
  if (regions.length < 4) throw new Error(`Недостаточно ядер помещений: ${regions.length}`)

  const exterior = new Set<number>()
  const closedExterior = findExteriorFromBounds(closedDoors, width, height, bounds)
  regions.forEach((region, owner) => {
    const exteriorPixels = region.pixels.reduce((count, pixel) => count + closedExterior[pixel], 0)
    if (exteriorPixels / region.pixels.length > 0.5) exterior.add(owner)
  })

  const owners = new Int16Array(width * height).fill(NONE)
  const queue = new Int32Array(width * height)
  let head = 0
  let tail = 0
  regions.forEach((region, owner) => region.pixels.forEach(pixel => {
    owners[pixel] = owner
    queue[tail++] = pixel
  }))
  const adjacency = regions.map(() => new Set<number>())
  while (head < tail) {
    const current = queue[head++]
    const x = current % width
    const neighbors = [current - width, current + width, current - 1, current + 1]
    for (const neighbor of neighbors) {
      if (neighbor < 0 || neighbor >= owners.length || structuralWalls[neighbor]) continue
      const nx = neighbor % width
      const ny = Math.floor(neighbor / width)
      if (nx < bounds.left || nx > bounds.right || ny < bounds.top || ny > bounds.bottom || Math.abs(nx - x) > 1) continue
      if (owners[neighbor] === NONE) {
        owners[neighbor] = owners[current]
        queue[tail++] = neighbor
      } else if (owners[neighbor] !== owners[current]) {
        adjacency[owners[current]].add(owners[neighbor])
        adjacency[owners[neighbor]].add(owners[current])
      }
    }
  }

  const centerX = (bounds.left + bounds.right) / 2
  const centerY = (bounds.top + bounds.bottom) / 2
  let commonOwner = NONE
  let commonScore = -Infinity
  regions.forEach((region, owner) => {
    if (exterior.has(owner)) return
    const cx = region.sumX / region.pixels.length
    const cy = region.sumY / region.pixels.length
    const nx = Math.abs(cx - centerX) / Math.max(1, bounds.right - bounds.left)
    const ny = Math.abs(cy - centerY) / Math.max(1, bounds.bottom - bounds.top)
    const degree = [...adjacency[owner]].filter(neighbor => !exterior.has(neighbor)).length
    const regionWidth = region.maxX - region.minX + 1
    const regionHeight = region.maxY - region.minY + 1
    const elongation = Math.max(regionWidth / regionHeight, regionHeight / regionWidth)
    const centrality = Math.max(0.1, 1.25 - nx * 2.2 - ny * 1.5)
    const score = region.pixels.length * (1 + degree * 0.8) * centrality * (elongation > 2 ? 1.3 : 1)
    if (score > commonScore) { commonScore = score; commonOwner = owner }
  })
  const corridorRequired = options.requireCommonSpaceContact !== false && !options.individualRooms
  if (commonOwner === NONE && corridorRequired) throw new Error('Не удалось найти общий коридор')

  const planWidth = bounds.right - bounds.left
  const planHeight = bounds.bottom - bounds.top
  const planArea = planWidth * planHeight
  const commonOwners = new Set<number>(commonOwner === NONE ? [] : [commonOwner])
  if (commonOwner !== NONE) regions.forEach((region, owner) => {
      if (exterior.has(owner)) return
      const cx = region.sumX / region.pixels.length
      const cy = region.sumY / region.pixels.length
      const regionWidth = region.maxX - region.minX + 1
      const regionHeight = region.maxY - region.minY + 1
      const degree = [...adjacency[owner]].filter(neighbor => !exterior.has(neighbor)).length
      const horizontalHall = Math.abs(cy - centerY) < planHeight * 0.16 && regionWidth > planWidth * 0.16
      const verticalCore = Math.abs(cx - centerX) < planWidth * 0.16 && regionHeight > planHeight * 0.18
      if (degree >= 2 && (horizontalHall || verticalCore)) commonOwners.add(owner)
    })
  const commonCenterY = commonOwner === NONE
    ? centerY
    : regions[commonOwner].sumY / regions[commonOwner].pixels.length
  let commonExpanded = true
  while (commonExpanded) {
    commonExpanded = false
    regions.forEach((region, owner) => {
      if (exterior.has(owner) || commonOwners.has(owner)) return
      const cx = region.sumX / region.pixels.length
      const cy = region.sumY / region.pixels.length
      const centralHall = Math.abs(cx - centerX) < planWidth * 0.19 && Math.abs(cy - centerY) < planHeight * 0.34
      const corridorBand = Math.abs(cy - commonCenterY) < planHeight * 0.16
      const usefulSize = region.pixels.length > planArea * 0.0035
      const degree = [...adjacency[owner]].filter(neighbor => !exterior.has(neighbor)).length
      const regionWidth = region.maxX - region.minX + 1
      const regionHeight = region.maxY - region.minY + 1
      const corridorLike = Math.max(regionWidth / regionHeight, regionHeight / regionWidth) > 1.65 || degree >= 3
      const touchesKnownCommon = [...adjacency[owner]].some(neighbor => commonOwners.has(neighbor))
      if (commonOwner !== NONE && (centralHall || (corridorBand && corridorLike)) && usefulSize && degree >= 2 && touchesKnownCommon) {
        commonOwners.add(owner)
        commonExpanded = true
      }
    })
  }

  const blockedOwners = new Set([...exterior, ...commonOwners])
  if (options.individualRooms) {
    const roomContours = regions
      .map((_, owner) => blockedOwners.has(owner) ? [] : normalizeRoomContour(traceContour(owners, width, height, owner)))
      .filter(contour => contour.length >= 3 && polygonArea(contour) > width * height * 0.0012)
    if (roomContours.length < 2) throw new Error(`Нейросеть нашла слишком мало отдельных помещений: ${roomContours.length}`)
    return { apartmentContours: roomContours, roomGroups: roomContours.map(contour => [contour]) }
  }
  const proximityOwners = new Int16Array(width * height).fill(NONE)
  const proximityQueue = new Int32Array(width * height)
  const proximityContacts = new Map<string, number[]>()
  const proximityKey = (first: number, second: number) => first < second ? `${first}:${second}` : `${second}:${first}`
  head = 0
  tail = 0
  regions.forEach((region, owner) => region.pixels.forEach(pixel => {
    proximityOwners[pixel] = owner
    proximityQueue[tail++] = pixel
  }))
  while (head < tail) {
    const current = proximityQueue[head++]
    const x = current % width
    for (const neighbor of [current - width, current + width, current - 1, current + 1]) {
      if (neighbor < 0 || neighbor >= proximityOwners.length) continue
      const nx = neighbor % width
      const ny = Math.floor(neighbor / width)
      if (nx < bounds.left || nx > bounds.right || ny < bounds.top || ny > bounds.bottom || Math.abs(nx - x) > 1) continue
      if (proximityOwners[neighbor] === NONE) {
        proximityOwners[neighbor] = proximityOwners[current]
        proximityQueue[tail++] = neighbor
      } else if (proximityOwners[neighbor] !== proximityOwners[current]) {
        const key = proximityKey(proximityOwners[current], proximityOwners[neighbor])
        const samples = proximityContacts.get(key) ?? []
        if (samples.length < 48) samples.push(current)
        proximityContacts.set(key, samples)
      }
    }
  }

  const mergeAdjacency = regions.map(() => new Set<number>())
  const proximityEdges: Array<{ first: number; second: number; strength: number }> = []
  proximityContacts.forEach((samples, key) => {
    const [first, second] = key.split(':').map(Number)
    if (blockedOwners.has(first) || blockedOwners.has(second)) return
    let structuralHits = 0
    let sampleCount = 0
    const measuredThicknesses: number[] = []
    samples.forEach(sample => {
      const centerX = sample % width
      const centerY = Math.floor(sample / width)
      for (let dy = -2; dy <= 2; dy += 1) {
        for (let dx = -2; dx <= 2; dx += 1) {
          const x = centerX + dx
          const y = centerY + dy
          if (x < bounds.left || x > bounds.right || y < bounds.top || y > bounds.bottom) continue
          structuralHits += structuralWalls[y * width + x]
          sampleCount += 1
          const thickness = wallHierarchy.thickness[y * width + x]
          if (thickness) measuredThicknesses.push(thickness)
        }
      }
    })
    measuredThicknesses.sort((a, b) => a - b)
    const boundaryThickness = measuredThicknesses.length
      ? measuredThicknesses[Math.floor(measuredThicknesses.length * 0.6)]
      : 0
    const strength = boundaryThickness / wallHierarchy.thicknessThreshold
    proximityEdges.push({ first, second, strength })
    // Contacts through a thin partition or a real doorway have little or no
    // thick-wall core. An uninterrupted bearing wall stays close to 100%.
    if (!sampleCount || structuralHits / sampleCount > 0.24) return
    mergeAdjacency[first].add(second)
    mergeAdjacency[second].add(first)
  })

  const ownerAssignment = new Int16Array(regions.length).fill(NONE)
  const groups: number[][] = []
  regions.forEach((_, startOwner) => {
    if (blockedOwners.has(startOwner) || ownerAssignment[startOwner] !== NONE) return
    const groupIndex = groups.length
    const group: number[] = []
    const ownerQueue = [startOwner]
    ownerAssignment[startOwner] = groupIndex
    for (let cursor = 0; cursor < ownerQueue.length; cursor += 1) {
      const owner = ownerQueue[cursor]
      group.push(owner)
      mergeAdjacency[owner].forEach(neighbor => {
        if (blockedOwners.has(neighbor) || ownerAssignment[neighbor] !== NONE) return
        // If two room cores can meet without crossing a thick-wall pixel,
        // the opening belongs to the apartment. Thin partitions therefore
        // join rooms, while the common corridor remains an explicit blocker.
        ownerAssignment[neighbor] = groupIndex
        ownerQueue.push(neighbor)
      })
    }
    groups.push(group)
  })
  const usableGroups = groups.filter(group => {
    const coreArea = group.reduce((sum, owner) => sum + regions[owner].pixels.length, 0)
    const reachesCommonSpace = group.some(owner => [...adjacency[owner]].some(neighbor => commonOwners.has(neighbor)))
    const contactAllowed = options.requireCommonSpaceContact === false || reachesCommonSpace
    return contactAllowed && coreArea > planArea * 0.004 && coreArea < planArea * 0.38
  })
  const assignedApartment = new Int16Array(regions.length).fill(NONE)
  usableGroups.forEach((group, groupIndex) => group.forEach(owner => { assignedApartment[owner] = groupIndex }))
  const sortedEdges = [...proximityEdges].sort((first, second) => first.strength - second.strength)
  let roomsExpanded = true
  while (roomsExpanded) {
    roomsExpanded = false
    for (const edge of sortedEdges) {
      const firstGroup = assignedApartment[edge.first]
      const secondGroup = assignedApartment[edge.second]
      if (firstGroup === secondGroup || (firstGroup === NONE && secondGroup === NONE)) continue
      // Never merge two established entrances. Only absorb an unassigned room
      // through a doorway or a wall thinner than the structural boundary.
      if (firstGroup !== NONE && secondGroup !== NONE) continue
      if (edge.strength > 2.3) continue
      const apartment = firstGroup !== NONE ? firstGroup : secondGroup
      const room = firstGroup === NONE ? edge.first : edge.second
      assignedApartment[room] = apartment
      usableGroups[apartment].push(room)
      roomsExpanded = true
    }
  }
  const regionCenter = (owner: number) => ({
    x: regions[owner].sumX / regions[owner].pixels.length,
    y: regions[owner].sumY / regions[owner].pixels.length,
  })
  regions.forEach((_, room) => {
    if (blockedOwners.has(room) || assignedApartment[room] !== NONE) return
    const from = regionCenter(room)
    let bestApartment = NONE
    let bestScore = Infinity
    usableGroups.forEach((group, apartment) => group.forEach(target => {
      const to = regionCenter(target)
      const distance = Math.hypot(to.x - from.x, to.y - from.y)
      const steps = Math.max(2, Math.ceil(distance))
      let commonCrossings = 0
      let wallCost = 0
      for (let step = 0; step <= steps; step += 1) {
        const ratio = step / steps
        const x = Math.max(bounds.left, Math.min(bounds.right, Math.round(from.x + (to.x - from.x) * ratio)))
        const y = Math.max(bounds.top, Math.min(bounds.bottom, Math.round(from.y + (to.y - from.y) * ratio)))
        const index = y * width + x
        if (commonOwners.has(owners[index])) commonCrossings += 1
        wallCost += wallHierarchy.thickness[index]
      }
      if (commonCrossings > Math.max(3, steps * 0.025)) return
      const score = distance + wallCost * 5
      if (score < bestScore) { bestScore = score; bestApartment = apartment }
    }))
    if (bestApartment === NONE) return
    assignedApartment[room] = bestApartment
    usableGroups[bestApartment].push(room)
  })
  if (usableGroups.length < 2 || usableGroups.length > 24) {
    throw new Error(`Найдено кандидатов квартир: ${usableGroups.length} (помещений: ${regions.length}, общих зон: ${commonOwners.size}, порог стены: ${wallHierarchy.thicknessThreshold}px)`)
  }

  const ownerToGroup = new Int16Array(regions.length).fill(usableGroups.length)
  usableGroups.forEach((group, groupIndex) => group.forEach(owner => { ownerToGroup[owner] = groupIndex }))
  const partition = new Int16Array(width * height).fill(NONE)
  head = 0
  tail = 0
  for (let index = 0; index < owners.length; index += 1) {
    if (owners[index] === NONE) continue
    partition[index] = ownerToGroup[owners[index]]
    queue[tail++] = index
  }
  while (head < tail) {
    const current = queue[head++]
    const x = current % width
    for (const neighbor of [current - width, current + width, current - 1, current + 1]) {
      if (neighbor < 0 || neighbor >= partition.length || partition[neighbor] !== NONE) continue
      const nx = neighbor % width
      const ny = Math.floor(neighbor / width)
      if (nx < bounds.left || nx > bounds.right || ny < bounds.top || ny > bounds.bottom || Math.abs(nx - x) > 1) continue
      partition[neighbor] = partition[current]
      queue[tail++] = neighbor
    }
  }
  for (let index = 0; index < partition.length; index += 1) {
    if (preciseExterior[index]) partition[index] = usableGroups.length
  }

  const simplifyTolerance = Math.max(4.5, Math.min(width, height) * 0.0065)
  const apartmentContours = usableGroups.map((_, owner) => simplifyClosed(traceContour(partition, width, height, owner), simplifyTolerance))
    .filter(contour => contour.length >= 3 && polygonArea(contour) > width * height * 0.003)
    .sort((a, b) => {
      const ay = a.reduce((sum, point) => sum + point.y, 0) / a.length
      const by = b.reduce((sum, point) => sum + point.y, 0) / b.length
      if (Math.abs(ay - by) > height * 0.08) return ay - by
      return Math.min(...a.map(point => point.x)) - Math.min(...b.map(point => point.x))
    })
  const roomGroups = usableGroups.map(group => group
    .map(owner => normalizeRoomContour(traceContour(owners, width, height, owner)))
    .filter(contour => contour.length >= 3 && polygonArea(contour) > width * height * 0.0012))
    .filter(group => group.length > 0)
  return { apartmentContours, roomGroups }
}

export function detectMonochromeContours(data: Uint8ClampedArray, width: number, height: number) {
  return analyzeMonochromePlan(data, width, height).apartmentContours
}

export function detectMonochromeRoomGroups(data: Uint8ClampedArray, width: number, height: number, options?: MonochromePlanOptions) {
  return analyzeMonochromePlan(data, width, height, options).roomGroups
}

export function detectMonochromeRooms(data: Uint8ClampedArray, width: number, height: number) {
  return analyzeMonochromePlan(data, width, height, { individualRooms: true, neuralWalls: true }).apartmentContours
}
