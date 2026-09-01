import { describe, expect, it } from 'vitest'
import { buildApartmentEnvelope, buildVertexIndex, collectCoincidentVertices, collapseVertex, findCollapseTarget, moveCoincidentVerticesToPoint, moveEdgeByDelta, snapPointToAxes, unionPolygons } from './geometryEdit'
import type { Apartment } from './types'

const apartment = (id: string, polygons: Apartment['polygons'], visible = true): Apartment => ({
  id,
  name: id,
  color: '#fff',
  opacity: 1,
  visible,
  polygons,
})

const rectangle = (x: number, y: number, width: number, height: number) => [
  { x, y },
  { x: x + width, y },
  { x: x + width, y: y + height },
  { x, y: y + height },
]

const bounds = (polygons: Apartment['polygons']) => {
  const points = polygons.flat()
  return {
    minX: Math.min(...points.map(point => point.x)),
    maxX: Math.max(...points.map(point => point.x)),
    minY: Math.min(...points.map(point => point.y)),
    maxY: Math.max(...points.map(point => point.y)),
  }
}

const polygonArea = (polygon: Apartment['polygons'][number]) => Math.abs(polygon.reduce((area, point, index) => {
  const next = polygon[(index + 1) % polygon.length]
  return area + point.x * next.y - next.x * point.y
}, 0) / 2)

describe('geometry edit helpers', () => {
  it('unions adjacent room polygons into one outer contour', () => {
    const polygons = unionPolygons([
      [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }],
      [{ x: 10, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 10 }, { x: 10, y: 10 }],
    ])

    expect(polygons).toEqual([[{ x: 0, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 10 }, { x: 0, y: 10 }]])
  })

  it('preserves concave corners in polygon unions', () => {
    const polygons = unionPolygons([
      [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 20 }, { x: 0, y: 20 }],
      [{ x: 10, y: 10 }, { x: 20, y: 10 }, { x: 20, y: 20 }, { x: 10, y: 20 }],
    ])

    expect(polygons).toEqual([[{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 20, y: 10 }, { x: 20, y: 20 }, { x: 0, y: 20 }]])
  })

  it('keeps separate union components as separate contours', () => {
    const polygons = unionPolygons([
      [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }],
      [{ x: 20, y: 0 }, { x: 30, y: 0 }, { x: 30, y: 10 }, { x: 20, y: 10 }],
    ])

    expect(polygons).toEqual([
      [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }],
      [{ x: 20, y: 0 }, { x: 30, y: 0 }, { x: 30, y: 10 }, { x: 20, y: 10 }],
    ])
  })

  it('returns an empty union for empty or degenerate polygon sets', () => {
    expect(unionPolygons([])).toEqual([])
    expect(unionPolygons([
      [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 20, y: 0 }],
      [{ x: 30, y: 0 }, { x: 40, y: 0 }, { x: 50, y: 0 }],
    ])).toEqual([])
  })

  it('builds one apartment envelope across a gap between facing room edges', () => {
    const polygons = buildApartmentEnvelope([
      rectangle(0, 0, 10, 10),
      rectangle(28, 0, 10, 10),
    ])

    expect(polygons).toHaveLength(1)
    expect(bounds(polygons)).toMatchObject({ minX: 0, maxX: 38, minY: 0, maxY: 10 })
  })

  it('keeps a concave apartment envelope when gapped rooms form an L shape', () => {
    const polygons = buildApartmentEnvelope([
      rectangle(0, 0, 10, 24),
      rectangle(24, 14, 10, 10),
    ])
    const box = bounds(polygons)
    const boxArea = (box.maxX - box.minX) * (box.maxY - box.minY)

    expect(polygons).toHaveLength(1)
    expect(polygonArea(polygons[0])).toBeLessThan(boxArea)
  })

  it('connects several separated components through local geometric bridges', () => {
    const polygons = buildApartmentEnvelope([
      rectangle(0, 0, 10, 10),
      rectangle(28, 0, 10, 10),
      rectangle(28, 26, 10, 10),
    ])

    expect(polygons).toHaveLength(1)
    expect(bounds(polygons)).toMatchObject({ minX: 0, maxX: 38, minY: 0, maxY: 36 })
  })

  it('finds collapse targets through the bucket index and skips the moved vertex', () => {
    const apartments = [
      apartment('a', [[{ x: 0, y: 0 }, { x: 30, y: 0 }, { x: 30, y: 30 }, { x: 0, y: 30 }]]),
      apartment('hidden', [[{ x: 94, y: 96 }, { x: 150, y: 96 }, { x: 150, y: 150 }]], false),
    ]
    const index = buildVertexIndex(apartments, 32)

    expect(findCollapseTarget(index, { apartmentId: 'a', polygonIndex: 0, vertexIndex: 1 }, { x: 31, y: 1 }, 8)).toEqual(null)
    expect(findCollapseTarget(index, { apartmentId: 'a', polygonIndex: 0, vertexIndex: 1 }, { x: 100, y: 100 }, 10)).toMatchObject({
      apartmentId: 'hidden',
      polygonIndex: 0,
      vertexIndex: 0,
      point: { x: 94, y: 96 },
    })
    expect(findCollapseTarget(index, { apartmentId: 'a', polygonIndex: 0, vertexIndex: 1 }, { x: 100, y: 100 }, 4)).toEqual(null)
  })

  it('snaps Shift drags to horizontal and vertical neighbor axes', () => {
    const apartments = [
      apartment('a', [[{ x: 50, y: 50 }, { x: 130, y: 55 }, { x: 46, y: 145 }, { x: 0, y: 0 }]]),
    ]
    const index = buildVertexIndex(apartments, 64)

    expect(snapPointToAxes(index, { apartmentId: 'a', polygonIndex: 0, vertexIndex: 0 }, { x: 52, y: 51 }).point).toEqual({ x: 46, y: 55 })
  })

  it('collapses vertices across contours by moving the source onto the target coordinate', () => {
    const apartments = [
      apartment('a', [[{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }]]),
      apartment('b', [[{ x: 50, y: 50 }, { x: 80, y: 50 }, { x: 80, y: 80 }]]),
    ]
    const result = collapseVertex(apartments, { apartmentId: 'a', polygonIndex: 0, vertexIndex: 1 }, {
      apartmentId: 'b',
      polygonIndex: 0,
      vertexIndex: 0,
      point: { x: 50, y: 50 },
    })

    expect(result.collapsed).toBe(true)
    expect(result.sourceRemoved).toBe(false)
    expect(result.selectedVertex).toEqual({ apartmentId: 'b', polygonIndex: 0, vertexIndex: 0 })
    expect(result.apartments[0].polygons[0][1]).toEqual({ x: 50, y: 50 })
    expect(result.apartments[1]).toEqual(apartments[1])
  })

  it('moves collapsed coincident vertices as one point', () => {
    const apartments = [
      apartment('a', [[{ x: 0, y: 0 }, { x: 50, y: 50 }, { x: 10, y: 10 }]]),
      apartment('b', [[{ x: 50, y: 50 }, { x: 80, y: 50 }, { x: 80, y: 80 }]]),
    ]

    const moved = moveCoincidentVerticesToPoint(apartments, { apartmentId: 'b', polygonIndex: 0, vertexIndex: 0 }, { x: 60, y: 70 })

    expect(moved[0].polygons[0][1]).toEqual({ x: 60, y: 70 })
    expect(moved[1].polygons[0][0]).toEqual({ x: 60, y: 70 })
  })

  it('moves both edge endpoints and matching vertices in adjacent polygons', () => {
    const apartments = [
      apartment('a', [[{ x: 0, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 20 }, { x: 0, y: 20 }]]),
      apartment('b', [[{ x: 20, y: 0 }, { x: 40, y: 0 }, { x: 40, y: 20 }, { x: 20, y: 20 }]]),
    ]

    const moved = moveEdgeByDelta(apartments, { apartmentId: 'a', polygonIndex: 0, edgeIndex: 1 }, { x: 5, y: 3 })

    expect(moved[0].polygons[0]).toEqual([{ x: 0, y: 0 }, { x: 25, y: 3 }, { x: 25, y: 23 }, { x: 0, y: 20 }])
    expect(moved[1].polygons[0]).toEqual([{ x: 25, y: 3 }, { x: 40, y: 0 }, { x: 40, y: 20 }, { x: 25, y: 23 }])
  })

  it('ignores the whole coincident group when searching for a collapse target', () => {
    const apartments = [
      apartment('a', [[{ x: 0, y: 0 }, { x: 50, y: 50 }, { x: 10, y: 10 }]]),
      apartment('b', [[{ x: 50, y: 50 }, { x: 80, y: 50 }, { x: 80, y: 80 }]]),
      apartment('c', [[{ x: 54, y: 50 }, { x: 100, y: 50 }, { x: 100, y: 80 }]]),
    ]
    const source = { apartmentId: 'a', polygonIndex: 0, vertexIndex: 1 }
    const group = collectCoincidentVertices(apartments, source)
    const target = findCollapseTarget(buildVertexIndex(apartments), source, { x: 50, y: 50 }, 8, group)

    expect(target).toMatchObject({ apartmentId: 'c', polygonIndex: 0, vertexIndex: 0 })
  })

  it('removes the moved vertex when collapsing onto an adjacent point in the same polygon', () => {
    const apartments = [
      apartment('a', [[{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 20 }, { x: 0, y: 20 }]]),
    ]
    const result = collapseVertex(apartments, { apartmentId: 'a', polygonIndex: 0, vertexIndex: 1 }, {
      apartmentId: 'a',
      polygonIndex: 0,
      vertexIndex: 2,
      point: { x: 20, y: 0 },
    })

    expect(result.collapsed).toBe(true)
    expect(result.sourceRemoved).toBe(true)
    expect(result.selectedVertex).toEqual({ apartmentId: 'a', polygonIndex: 0, vertexIndex: 1 })
    expect(result.apartments[0].polygons[0]).toEqual([{ x: 0, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 20 }, { x: 0, y: 20 }])
  })

  it('does not collapse adjacent triangle vertices when removal would invalidate the polygon', () => {
    const apartments = [
      apartment('a', [[{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 0, y: 10 }]]),
    ]
    const result = collapseVertex(apartments, { apartmentId: 'a', polygonIndex: 0, vertexIndex: 1 }, {
      apartmentId: 'a',
      polygonIndex: 0,
      vertexIndex: 2,
      point: { x: 0, y: 10 },
    })

    expect(result).toEqual({
      apartments,
      collapsed: false,
      sourceRemoved: false,
      selectedVertex: { apartmentId: 'a', polygonIndex: 0, vertexIndex: 1 },
    })
  })
})
