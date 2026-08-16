import { describe, expect, it } from 'vitest'
import type { Apartment } from './types'
import { chooseSaferDetection } from './opencvPreprocess'

const apartments = (count: number, size = 10): Apartment[] => Array.from({ length: count }, (_, index) => ({
  id: `a-${index}`,
  name: `Квартира ${index + 1}`,
  color: '#A0DFFE',
  opacity: 1,
  visible: true,
  polygons: [[{ x: 0, y: 0 }, { x: size, y: 0 }, { x: size, y: size }, { x: 0, y: size }]],
}))

describe('OpenCV safety fallback', () => {
  it('keeps the classic result when OpenCV loses several apartments', () => {
    const result = chooseSaferDetection(apartments(7), apartments(5))
    expect(result.used).toBe('classic')
    expect(result.apartments).toHaveLength(7)
  })

  it('allows a comparable enhanced result', () => {
    expect(chooseSaferDetection(apartments(7), apartments(7)).used).toBe('opencv')
  })
})
