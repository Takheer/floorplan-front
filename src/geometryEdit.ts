import polygonClipping, { type MultiPolygon, type Polygon, type Ring } from 'polygon-clipping'
import type { Apartment, Point } from './types'

export type GeometryEditConfig = {
  collapseRadius: number
  axisSnapTolerance: number
  axisSnapMaxDistance: number
  bucketSize: number
}

export const GEOMETRY_EDIT_CONFIG: GeometryEditConfig = {
  collapseRadius: 10,
  axisSnapTolerance: 8,
  axisSnapMaxDistance: 160,
  bucketSize: 64,
}

const COINCIDENT_EPSILON = 0.001

export type VertexRef = {
  apartmentId: string
  polygonIndex: number
  vertexIndex: number
  point: Point
}

export type VertexId = Pick<VertexRef, 'apartmentId' | 'polygonIndex' | 'vertexIndex'>

export type EdgeId = {
  apartmentId: string
  polygonIndex: number
  edgeIndex: number
}

export type VertexIndex = {
  bucketSize: number
  buckets: Map<string, VertexRef[]>
}

export type AxisSnap = {
  point: Point
  horizontalTarget?: VertexRef
  verticalTarget?: VertexRef
}

export type VertexCollapseResult = {
  apartments: Apartment[]
  collapsed: boolean
  sourceRemoved: boolean
  selectedVertex: VertexId
}

const bucketCoordinate = (value: number, bucketSize: number) => Math.floor(value / bucketSize)
const bucketKey = (x: number, y: number) => `${x}:${y}`
const vertexKey = (vertex: VertexId) => `${vertex.apartmentId}:${vertex.polygonIndex}:${vertex.vertexIndex}`

const pointToPair = (point: Point): [number, number] => [point.x, point.y]
const pairToPoint = ([x, y]: [number, number]): Point => ({ x, y })
const samePoint = (first: Point, second: Point) => first.x === second.x && first.y === second.y
const GEOMETRY_EPSILON = 0.000001
const PARALLEL_EDGE_DOT = Math.cos(Math.PI / 12)

function polygonToGeom(polygon: Point[]): Polygon {
  return [polygon.map(pointToPair)]
}

function ringToPolygon(ring: Ring): Point[] {
  const points = ring.map(pairToPoint)
  const last = points.at(-1)
  return points.length > 1 && last && samePoint(points[0], last) ? points.slice(0, -1) : points
}

function resultToPolygons(result: MultiPolygon) {
  return result.flatMap(polygon => polygon.map(ringToPolygon).filter(ring => ring.length >= 3))
}

function unionGeometry(polygons: Point[][]): MultiPolygon {
  const validPolygons = polygons.filter(polygon => polygon.length >= 3)
  if (!validPolygons.length) return []
  return polygonClipping.union(polygonToGeom(validPolygons[0]), ...validPolygons.slice(1).map(polygonToGeom))
}

export function unionPolygons(polygons: Point[][]): Point[][] {
  return resultToPolygons(unionGeometry(polygons))
}

type Vector = Point

type Segment = {
  start: Point
  end: Point
  direction: Vector
  length: number
}

type EnvelopeComponent = {
  polygon: Point[]
  segments: Segment[]
  scale: number
}

type BridgeCandidate = {
  first: number
  second: number
  distance: number
  score: number
  polygon: Point[]
}

type ClosestSegmentPoints = {
  first: Point
  second: Point
  distance: number
}

const addPoints = (first: Point, second: Point): Point => ({ x: first.x + second.x, y: first.y + second.y })
const subtractPoints = (first: Point, second: Point): Vector => ({ x: first.x - second.x, y: first.y - second.y })
const scaleVector = (vector: Vector, scale: number): Vector => ({ x: vector.x * scale, y: vector.y * scale })
const dot = (first: Vector, second: Vector) => first.x * second.x + first.y * second.y
const vectorLength = (vector: Vector) => Math.hypot(vector.x, vector.y)
const pointDistance = (first: Point, second: Point) => vectorLength(subtractPoints(first, second))
const midpoint = (first: Point, second: Point): Point => ({ x: (first.x + second.x) / 2, y: (first.y + second.y) / 2 })
const perpendicular = (vector: Vector): Vector => ({ x: -vector.y, y: vector.x })
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))

function normalize(vector: Vector): Vector {
  const length = vectorLength(vector)
  return length <= GEOMETRY_EPSILON ? { x: 0, y: 0 } : { x: vector.x / length, y: vector.y / length }
}

function segmentPointAtProjection(segment: Segment, axis: Vector, projection: number) {
  const startProjection = dot(segment.start, axis)
  const endProjection = dot(segment.end, axis)
  const delta = endProjection - startProjection
  const t = Math.abs(delta) <= GEOMETRY_EPSILON ? 0 : clamp((projection - startProjection) / delta, 0, 1)
  return addPoints(segment.start, scaleVector(subtractPoints(segment.end, segment.start), t))
}

function closestPointOnSegment(point: Point, segment: Segment) {
  const segmentVector = subtractPoints(segment.end, segment.start)
  const lengthSquared = dot(segmentVector, segmentVector)
  const t = lengthSquared <= GEOMETRY_EPSILON ? 0 : clamp(dot(subtractPoints(point, segment.start), segmentVector) / lengthSquared, 0, 1)
  return addPoints(segment.start, scaleVector(segmentVector, t))
}

function orientation(first: Point, second: Point, third: Point) {
  return (second.x - first.x) * (third.y - first.y) - (second.y - first.y) * (third.x - first.x)
}

function pointOnSegment(point: Point, segment: Segment) {
  return point.x >= Math.min(segment.start.x, segment.end.x) - GEOMETRY_EPSILON
    && point.x <= Math.max(segment.start.x, segment.end.x) + GEOMETRY_EPSILON
    && point.y >= Math.min(segment.start.y, segment.end.y) - GEOMETRY_EPSILON
    && point.y <= Math.max(segment.start.y, segment.end.y) + GEOMETRY_EPSILON
}

function segmentsIntersect(first: Segment, second: Segment) {
  const a = orientation(first.start, first.end, second.start)
  const b = orientation(first.start, first.end, second.end)
  const c = orientation(second.start, second.end, first.start)
  const d = orientation(second.start, second.end, first.end)
  if (Math.abs(a) <= GEOMETRY_EPSILON && pointOnSegment(second.start, first)) return true
  if (Math.abs(b) <= GEOMETRY_EPSILON && pointOnSegment(second.end, first)) return true
  if (Math.abs(c) <= GEOMETRY_EPSILON && pointOnSegment(first.start, second)) return true
  if (Math.abs(d) <= GEOMETRY_EPSILON && pointOnSegment(first.end, second)) return true
  return a * b < 0 && c * d < 0
}

function closestSegmentPoints(first: Segment, second: Segment): ClosestSegmentPoints {
  if (segmentsIntersect(first, second)) {
    const point = closestPointOnSegment(first.start, second)
    return { first: first.start, second: point, distance: pointDistance(first.start, point) }
  }

  const candidates: Array<Omit<ClosestSegmentPoints, 'distance'>> = [
    { first: first.start, second: closestPointOnSegment(first.start, second) },
    { first: first.end, second: closestPointOnSegment(first.end, second) },
    { first: closestPointOnSegment(second.start, first), second: second.start },
    { first: closestPointOnSegment(second.end, first), second: second.end },
  ]
  return candidates.reduce<ClosestSegmentPoints>((best, candidate) => {
    const distance = pointDistance(candidate.first, candidate.second)
    return distance < best.distance ? { ...candidate, distance } : best
  }, { ...candidates[0], distance: pointDistance(candidates[0].first, candidates[0].second) })
}

function polygonSegments(polygon: Point[]) {
  const segments: Segment[] = []
  polygon.forEach((point, index) => {
    const next = polygon[(index + 1) % polygon.length]
    const vector = subtractPoints(next, point)
    const length = vectorLength(vector)
    if (length > GEOMETRY_EPSILON) {
      segments.push({ start: point, end: next, direction: normalize(vector), length })
    }
  })
  return segments
}

function median(values: number[]) {
  if (!values.length) return 0
  const sorted = [...values].sort((first, second) => first - second)
  const center = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[center] : (sorted[center - 1] + sorted[center]) / 2
}

function makeComponent(polygon: Point[]): EnvelopeComponent {
  const segments = polygonSegments(polygon)
  return {
    polygon,
    segments,
    scale: Math.max(median(segments.map(segment => segment.length)), GEOMETRY_EPSILON),
  }
}

function projectedBridge(first: Segment, second: Segment) {
  if (Math.abs(dot(first.direction, second.direction)) < PARALLEL_EDGE_DOT) return null

  const axis = first.length >= second.length ? first.direction : second.direction
  const firstProjections = [dot(first.start, axis), dot(first.end, axis)]
  const secondProjections = [dot(second.start, axis), dot(second.end, axis)]
  const overlapStart = Math.max(Math.min(...firstProjections), Math.min(...secondProjections))
  const overlapEnd = Math.min(Math.max(...firstProjections), Math.max(...secondProjections))
  if (overlapEnd - overlapStart <= GEOMETRY_EPSILON) return null

  const firstStart = segmentPointAtProjection(first, axis, overlapStart)
  const firstEnd = segmentPointAtProjection(first, axis, overlapEnd)
  const secondStart = segmentPointAtProjection(second, axis, overlapStart)
  const secondEnd = segmentPointAtProjection(second, axis, overlapEnd)
  const firstCenter = midpoint(firstStart, firstEnd)
  const secondCenter = midpoint(secondStart, secondEnd)
  const connector = subtractPoints(secondCenter, firstCenter)
  const distance = vectorLength(connector)
  if (distance <= GEOMETRY_EPSILON) return null

  const connectorDirection = normalize(connector)
  const extension = Math.max(distance * 0.03, Math.min(first.length, second.length) * 0.01)
  return {
    distance,
    polygon: [
      addPoints(firstStart, scaleVector(connectorDirection, -extension)),
      addPoints(firstEnd, scaleVector(connectorDirection, -extension)),
      addPoints(secondEnd, scaleVector(connectorDirection, extension)),
      addPoints(secondStart, scaleVector(connectorDirection, extension)),
    ],
  }
}

function pointBridge(first: Segment, second: Segment, firstScale: number, secondScale: number) {
  const closest = closestSegmentPoints(first, second)
  if (closest.distance <= GEOMETRY_EPSILON) return null

  const axis = normalize(subtractPoints(closest.second, closest.first))
  const width = Math.max(Math.min(first.length, second.length) * 0.2, Math.min(firstScale, secondScale) * 0.12)
  const halfWidth = width / 2
  const extension = Math.max(width * 0.35, closest.distance * 0.03)
  const normal = perpendicular(axis)
  const start = addPoints(closest.first, scaleVector(axis, -extension))
  const end = addPoints(closest.second, scaleVector(axis, extension))

  return {
    distance: closest.distance,
    polygon: [
      addPoints(start, scaleVector(normal, halfWidth)),
      addPoints(end, scaleVector(normal, halfWidth)),
      addPoints(end, scaleVector(normal, -halfWidth)),
      addPoints(start, scaleVector(normal, -halfWidth)),
    ],
  }
}

function bestBridgeCandidate(components: EnvelopeComponent[], firstIndex: number, secondIndex: number): BridgeCandidate | null {
  const first = components[firstIndex]
  const second = components[secondIndex]
  let best: BridgeCandidate | null = null

  first.segments.forEach(firstSegment => {
    second.segments.forEach(secondSegment => {
      const overlapBridge = projectedBridge(firstSegment, secondSegment)
      const bridge = overlapBridge ?? pointBridge(firstSegment, secondSegment, first.scale, second.scale)
      if (!bridge || bridge.polygon.length < 3) return

      const localScale = Math.max((first.scale + second.scale) / 2, GEOMETRY_EPSILON)
      const score = bridge.distance / localScale + (overlapBridge ? 0 : 0.35)
      if (!best || score < best.score) {
        best = { first: firstIndex, second: secondIndex, distance: bridge.distance, score, polygon: bridge.polygon }
      }
    })
  })

  return best
}

class DisjointSet {
  private parents: number[]

  constructor(size: number) {
    this.parents = Array.from({ length: size }, (_, index) => index)
  }

  find(item: number): number {
    const parent = this.parents[item]
    if (parent === item) return item
    const root = this.find(parent)
    this.parents[item] = root
    return root
  }

  union(first: number, second: number) {
    const firstRoot = this.find(first)
    const secondRoot = this.find(second)
    if (firstRoot === secondRoot) return false
    this.parents[secondRoot] = firstRoot
    return true
  }
}

const bridgeKey = (candidate: BridgeCandidate) => `${Math.min(candidate.first, candidate.second)}:${Math.max(candidate.first, candidate.second)}`

function relativeNeighborhoodBridges(candidates: BridgeCandidate[], componentCount: number) {
  const distances = new Map<string, number>()
  candidates.forEach(candidate => distances.set(bridgeKey(candidate), candidate.distance))

  return candidates.filter(candidate => {
    for (let component = 0; component < componentCount; component += 1) {
      if (component === candidate.first || component === candidate.second) continue
      const firstDistance = distances.get(bridgeKey({ ...candidate, second: component }))
      const secondDistance = distances.get(bridgeKey({ ...candidate, first: candidate.second, second: component }))
      if (firstDistance === undefined || secondDistance === undefined) continue
      if (Math.max(firstDistance, secondDistance) < candidate.distance) return false
    }
    return true
  })
}

function minimumSpanningBridges(candidates: BridgeCandidate[], componentCount: number) {
  const disjointSet = new DisjointSet(componentCount)
  return [...candidates]
    .sort((first, second) => first.score - second.score)
    .filter(candidate => disjointSet.union(candidate.first, candidate.second))
}

function selectBridgePolygons(components: EnvelopeComponent[]) {
  const candidates: BridgeCandidate[] = []
  for (let first = 0; first < components.length; first += 1) {
    for (let second = first + 1; second < components.length; second += 1) {
      const candidate = bestBridgeCandidate(components, first, second)
      if (candidate) candidates.push(candidate)
    }
  }

  const selected = new Map<string, BridgeCandidate>()
  relativeNeighborhoodBridges(candidates, components.length).forEach(candidate => selected.set(bridgeKey(candidate), candidate))
  minimumSpanningBridges(candidates, components.length).forEach(candidate => selected.set(bridgeKey(candidate), candidate))
  return [...selected.values()].map(candidate => candidate.polygon)
}

export function buildApartmentEnvelope(polygons: Point[][]): Point[][] {
  const validPolygons = polygons.filter(polygon => polygon.length >= 3)
  const initialUnion = unionGeometry(validPolygons)
  if (!initialUnion.length) return []
  if (initialUnion.length === 1) return resultToPolygons(initialUnion)

  const components = initialUnion
    .map(polygon => ringToPolygon(polygon[0]))
    .filter(polygon => polygon.length >= 3)
    .map(makeComponent)
    .filter(component => component.segments.length >= 3)
  if (components.length < 2) return resultToPolygons(initialUnion)

  const bridges = selectBridgePolygons(components)
  if (!bridges.length) return resultToPolygons(initialUnion)

  return unionPolygons([...validPolygons, ...bridges])
}

export function sameVertex(first: VertexId, second: VertexId) {
  return first.apartmentId === second.apartmentId
    && first.polygonIndex === second.polygonIndex
    && first.vertexIndex === second.vertexIndex
}

export function collectVertices(apartments: Apartment[]): VertexRef[] {
  return apartments.flatMap(apartment => apartment.polygons.flatMap((polygon, polygonIndex) =>
    polygon.map((point, vertexIndex) => ({ apartmentId: apartment.id, polygonIndex, vertexIndex, point })),
  ))
}

export function findVertex(apartments: Apartment[], source: VertexId): VertexRef | null {
  const apartment = apartments.find(apartment => apartment.id === source.apartmentId)
  const point = apartment?.polygons[source.polygonIndex]?.[source.vertexIndex]
  return point ? { ...source, point } : null
}

export function collectCoincidentVertices(apartments: Apartment[], source: VertexId, epsilon = COINCIDENT_EPSILON): VertexRef[] {
  const current = findVertex(apartments, source)
  if (!current) return []
  return collectVertices(apartments).filter(vertex =>
    Math.abs(vertex.point.x - current.point.x) <= epsilon && Math.abs(vertex.point.y - current.point.y) <= epsilon,
  )
}

export function buildVertexIndex(apartments: Apartment[], bucketSize = GEOMETRY_EDIT_CONFIG.bucketSize): VertexIndex {
  const buckets = new Map<string, VertexRef[]>()
  collectVertices(apartments).forEach(vertex => {
    const x = bucketCoordinate(vertex.point.x, bucketSize)
    const y = bucketCoordinate(vertex.point.y, bucketSize)
    const key = bucketKey(x, y)
    buckets.set(key, [...(buckets.get(key) ?? []), vertex])
  })
  return { bucketSize, buckets }
}

export function verticesInBox(index: VertexIndex, minX: number, maxX: number, minY: number, maxY: number): VertexRef[] {
  const startX = bucketCoordinate(minX, index.bucketSize)
  const endX = bucketCoordinate(maxX, index.bucketSize)
  const startY = bucketCoordinate(minY, index.bucketSize)
  const endY = bucketCoordinate(maxY, index.bucketSize)
  const vertices: VertexRef[] = []

  for (let bucketX = startX; bucketX <= endX; bucketX += 1) {
    for (let bucketY = startY; bucketY <= endY; bucketY += 1) {
      for (const vertex of index.buckets.get(bucketKey(bucketX, bucketY)) ?? []) {
        if (vertex.point.x >= minX && vertex.point.x <= maxX && vertex.point.y >= minY && vertex.point.y <= maxY) {
          vertices.push(vertex)
        }
      }
    }
  }

  return vertices
}

export function findCollapseTarget(index: VertexIndex, source: VertexId, point: Point, radius = GEOMETRY_EDIT_CONFIG.collapseRadius, ignoredVertices: VertexId[] = [source]): VertexRef | null {
  const radiusSquared = radius ** 2
  const ignored = new Set(ignoredVertices.map(vertexKey))
  let target: VertexRef | null = null
  let bestDistance = Infinity

  verticesInBox(index, point.x - radius, point.x + radius, point.y - radius, point.y + radius).forEach(vertex => {
    if (ignored.has(vertexKey(vertex))) return
    const distance = (vertex.point.x - point.x) ** 2 + (vertex.point.y - point.y) ** 2
    if (distance > radiusSquared || distance >= bestDistance) return
    bestDistance = distance
    target = vertex
  })

  return target
}

function nearestAxisTarget(candidates: VertexRef[], source: VertexId, point: Point, axis: 'horizontal' | 'vertical', ignoredVertices: VertexId[]) {
  const ignored = new Set(ignoredVertices.map(vertexKey))
  let target: VertexRef | undefined
  let bestPrimaryDistance = Infinity
  let bestSecondaryDistance = Infinity

  candidates.forEach(vertex => {
    if (ignored.has(vertexKey(vertex)) || sameVertex(source, vertex)) return
    const primaryDistance = axis === 'horizontal' ? Math.abs(vertex.point.x - point.x) : Math.abs(vertex.point.y - point.y)
    const secondaryDistance = axis === 'horizontal' ? Math.abs(vertex.point.y - point.y) : Math.abs(vertex.point.x - point.x)
    if (primaryDistance > bestPrimaryDistance) return
    if (primaryDistance === bestPrimaryDistance && secondaryDistance >= bestSecondaryDistance) return
    bestPrimaryDistance = primaryDistance
    bestSecondaryDistance = secondaryDistance
    target = vertex
  })

  return target
}

export function snapPointToAxes(index: VertexIndex, source: VertexId, point: Point, config: GeometryEditConfig = GEOMETRY_EDIT_CONFIG, ignoredVertices: VertexId[] = [source]): AxisSnap {
  const horizontalCandidates = verticesInBox(
    index,
    point.x - config.axisSnapMaxDistance,
    point.x + config.axisSnapMaxDistance,
    point.y - config.axisSnapTolerance,
    point.y + config.axisSnapTolerance,
  )
  const verticalCandidates = verticesInBox(
    index,
    point.x - config.axisSnapTolerance,
    point.x + config.axisSnapTolerance,
    point.y - config.axisSnapMaxDistance,
    point.y + config.axisSnapMaxDistance,
  )
  const horizontalTarget = nearestAxisTarget(horizontalCandidates, source, point, 'horizontal', ignoredVertices)
  const verticalTarget = nearestAxisTarget(verticalCandidates, source, point, 'vertical', ignoredVertices)

  return {
    point: {
      x: verticalTarget ? verticalTarget.point.x : point.x,
      y: horizontalTarget ? horizontalTarget.point.y : point.y,
    },
    ...(horizontalTarget ? { horizontalTarget } : {}),
    ...(verticalTarget ? { verticalTarget } : {}),
  }
}

function polygonLength(apartments: Apartment[], vertex: VertexId) {
  return apartments.find(apartment => apartment.id === vertex.apartmentId)?.polygons[vertex.polygonIndex]?.length ?? 0
}

function samePolygon(first: VertexId, second: VertexId) {
  return first.apartmentId === second.apartmentId && first.polygonIndex === second.polygonIndex
}

function adjacentInPolygon(firstIndex: number, secondIndex: number, length: number) {
  return (firstIndex + 1) % length === secondIndex || (secondIndex + 1) % length === firstIndex
}

export function canCollapseVertex(apartments: Apartment[], source: VertexId, target: VertexId) {
  const length = polygonLength(apartments, source)
  if (length < 3 || sameVertex(source, target)) return false
  if (!samePolygon(source, target)) return true
  if (!adjacentInPolygon(source.vertexIndex, target.vertexIndex, length)) return true
  return length > 3
}

export function moveVertexToPoint(apartments: Apartment[], source: VertexId, point: Point) {
  return apartments.map(apartment => apartment.id !== source.apartmentId ? apartment : {
    ...apartment,
    polygons: apartment.polygons.map((polygon, polygonIndex) => polygonIndex !== source.polygonIndex ? polygon : polygon.map((vertex, vertexIndex) =>
      vertexIndex === source.vertexIndex ? point : vertex,
    )),
  })
}

export function moveCoincidentVerticesToPoint(apartments: Apartment[], source: VertexId, point: Point) {
  const vertices = collectCoincidentVertices(apartments, source)
  if (!vertices.length) return apartments
  const moved = new Set(vertices.map(vertexKey))

  return apartments.map(apartment => ({
    ...apartment,
    polygons: apartment.polygons.map((polygon, polygonIndex) => polygon.map((vertex, vertexIndex) =>
      moved.has(vertexKey({ apartmentId: apartment.id, polygonIndex, vertexIndex })) ? point : vertex,
    )),
  }))
}

export function moveEdgeByDelta(apartments: Apartment[], edge: EdgeId, delta: Point) {
  const polygon = apartments.find(apartment => apartment.id === edge.apartmentId)?.polygons[edge.polygonIndex]
  if (!polygon || polygon.length < 2 || edge.edgeIndex < 0 || edge.edgeIndex >= polygon.length) return apartments

  const start: VertexId = { apartmentId: edge.apartmentId, polygonIndex: edge.polygonIndex, vertexIndex: edge.edgeIndex }
  const end: VertexId = { apartmentId: edge.apartmentId, polygonIndex: edge.polygonIndex, vertexIndex: (edge.edgeIndex + 1) % polygon.length }
  const moved = new Set([
    ...collectCoincidentVertices(apartments, start),
    ...collectCoincidentVertices(apartments, end),
  ].map(vertexKey))

  return apartments.map(apartment => ({
    ...apartment,
    polygons: apartment.polygons.map((points, polygonIndex) => points.map((point, vertexIndex) =>
      moved.has(vertexKey({ apartmentId: apartment.id, polygonIndex, vertexIndex }))
        ? { x: point.x + delta.x, y: point.y + delta.y }
        : point,
    )),
  }))
}

export function collapseVertex(apartments: Apartment[], source: VertexId, target: VertexRef): VertexCollapseResult {
  if (!canCollapseVertex(apartments, source, target)) {
    return { apartments, collapsed: false, sourceRemoved: false, selectedVertex: source }
  }

  const sameTargetPolygon = samePolygon(source, target)
  const length = polygonLength(apartments, source)
  const removeSource = sameTargetPolygon && adjacentInPolygon(source.vertexIndex, target.vertexIndex, length)
  const selectedVertex = removeSource && source.vertexIndex < target.vertexIndex
    ? { apartmentId: target.apartmentId, polygonIndex: target.polygonIndex, vertexIndex: target.vertexIndex - 1 }
    : { apartmentId: target.apartmentId, polygonIndex: target.polygonIndex, vertexIndex: target.vertexIndex }

  const movedApartments = moveCoincidentVerticesToPoint(apartments, source, target.point)
  const nextApartments = removeSource ? movedApartments.map(apartment => apartment.id !== source.apartmentId ? apartment : {
    ...apartment,
    polygons: apartment.polygons.map((polygon, polygonIndex) => {
      if (polygonIndex !== source.polygonIndex) return polygon
      return polygon.filter((_, vertexIndex) => vertexIndex !== source.vertexIndex)
    }),
  }) : movedApartments

  return { apartments: nextApartments, collapsed: true, sourceRemoved: removeSource, selectedVertex }
}
