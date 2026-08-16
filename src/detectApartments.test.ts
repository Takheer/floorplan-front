import { describe, expect, it } from 'vitest'
import { groupNeuralRoomsByClassicApartments, rectangularizeNearRectangle } from './detectApartments'
import type { Apartment } from './types'

describe('detected contour geometry', () => {
  it('removes a door arc notch from an otherwise rectangular room', () => {
    const contour = [
      { x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 },
      { x: 92, y: 100 }, { x: 91, y: 88 }, { x: 84, y: 91 },
      { x: 76, y: 100 }, { x: 0, y: 100 },
    ]
    expect(rectangularizeNearRectangle(contour)).toEqual([
      { x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 },
    ])
  })

  it('completes a rectangle when a deep doorway recess obscures one corner', () => {
    const contour = [
      { x: 0, y: 20 }, { x: 62, y: 20 }, { x: 64, y: 2 },
      { x: 72, y: 10 }, { x: 86, y: 20 }, { x: 100, y: 20 },
      { x: 100, y: 100 }, { x: 0, y: 100 },
    ]
    expect(rectangularizeNearRectangle(contour)).toEqual([
      { x: 0, y: 2 }, { x: 100, y: 2 }, { x: 100, y: 100 }, { x: 0, y: 100 },
    ])
  })

  it('uses a curved doorway boundary to complete a larger missing corner', () => {
    const contour = [
      { x: 0, y: 28 }, { x: 58, y: 28 }, { x: 61, y: 0 },
      { x: 67, y: 12 }, { x: 75, y: 24 }, { x: 86, y: 31 },
      { x: 100, y: 34 }, { x: 100, y: 100 }, { x: 0, y: 100 },
    ]
    expect(rectangularizeNearRectangle(contour)).toEqual([
      { x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 },
    ])
  })

  it('ignores a large door-and-hall cut when the outer room remains rectangular', () => {
    const contour = [
      { x: 0, y: 34 }, { x: 52, y: 34 }, { x: 55, y: 0 },
      { x: 61, y: 14 }, { x: 69, y: 30 }, { x: 79, y: 40 },
      { x: 88, y: 44 }, { x: 100, y: 44 }, { x: 100, y: 100 }, { x: 0, y: 100 },
    ]
    expect(rectangularizeNearRectangle(contour)).toHaveLength(4)
  })

  it('keeps a materially L-shaped apartment', () => {
    const contour = [
      { x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 45 },
      { x: 55, y: 45 }, { x: 55, y: 100 }, { x: 0, y: 100 },
    ]
    expect(rectangularizeNearRectangle(contour)).toEqual(contour)
  })

  it('uses the classic apartment partition to group neural room contours', () => {
    const classic: Apartment[] = [
      { id: 'left', name: 'Левая', color: '#fff', opacity: 1, visible: true, polygons: [[{ x: 0, y: 0 }, { x: 90, y: 0 }, { x: 90, y: 100 }, { x: 0, y: 100 }]] },
      { id: 'right', name: 'Правая', color: '#fff', opacity: 1, visible: true, polygons: [[{ x: 110, y: 0 }, { x: 200, y: 0 }, { x: 200, y: 100 }, { x: 110, y: 100 }]] },
    ]
    const rooms = [
      [{ x: 5, y: 5 }, { x: 45, y: 5 }, { x: 45, y: 95 }, { x: 5, y: 95 }],
      [{ x: 50, y: 5 }, { x: 85, y: 5 }, { x: 85, y: 95 }, { x: 50, y: 95 }],
      [{ x: 115, y: 5 }, { x: 195, y: 5 }, { x: 195, y: 95 }, { x: 115, y: 95 }],
    ]
    const grouped = groupNeuralRoomsByClassicApartments(rooms, classic)
    expect(grouped.map(apartment => apartment.polygons.length)).toEqual([2, 1])
    expect(grouped.map(apartment => apartment.id)).toEqual(['left', 'right'])
  })
})
