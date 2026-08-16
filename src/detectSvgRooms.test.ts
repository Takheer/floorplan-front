import { describe, expect, it } from 'vitest'
import { normalizeRoomContour } from './detectSvgRooms'

const isOrthogonal = (points: { x: number; y: number }[]) => points.every((point, index) => {
  const next = points[(index + 1) % points.length]
  return point.x === next.x || point.y === next.y
})

describe('SVG room contour normalization', () => {
  it('turns a nearly rectangular room into four vertices', () => {
    const result = normalizeRoomContour([
      { x: 0, y: 0 }, { x: 30, y: 0 }, { x: 30, y: 2 }, { x: 32, y: 2 },
      { x: 32, y: 30 }, { x: 0, y: 30 },
    ])
    expect(result).toHaveLength(4)
    expect(isOrthogonal(result)).toBe(true)
  })

  it('keeps a concave room orthogonal while removing collinear points', () => {
    const result = normalizeRoomContour([
      { x: 0, y: 0 }, { x: 10, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 8 },
      { x: 8, y: 8 }, { x: 8, y: 20 }, { x: 0, y: 20 }, { x: 0, y: 10 },
    ])
    expect(result.length).toBeLessThan(8)
    expect(isOrthogonal(result)).toBe(true)
  })
})
