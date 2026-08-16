import { describe, expect, it } from 'vitest'
import { evaluateAgainstReference } from './referenceEvaluation'
import type { Apartment, ProjectFile } from './types'

const apartment = (id: string, x: number, width = 40): Apartment => ({
  id, name: id, color: '#fff', opacity: 1, visible: true,
  polygons: [[{ x, y: 10 }, { x: x + width, y: 10 }, { x: x + width, y: 50 }, { x, y: 50 }]],
})

const reference: ProjectFile = {
  version: 1,
  image: { fileName: 'plan.svg', width: 100, height: 60 },
  settings: { defaultOpacity: 1, blendMode: 'multiply' },
  apartments: [apartment('a', 5), apartment('b', 55)],
}

describe('reference evaluation', () => {
  it('matches identical apartments independently of their identifiers and order', () => {
    const result = evaluateAgainstReference([apartment('new-b', 55), apartment('new-a', 5)], reference)
    expect(result.score).toBe(1)
    expect(result.matchedCount).toBe(2)
  })

  it('penalizes missing and oversized geometry', () => {
    const result = evaluateAgainstReference([apartment('wide', 5, 90)], reference)
    expect(result.score).toBeLessThan(0.7)
    expect(result.referenceCount).toBe(2)
  })
})
