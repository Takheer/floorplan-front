import { describe, expect, it } from 'vitest'
import { argmaxClasses, computeLetterboxRect } from './neuralPreprocess'

describe('neural preprocessing helpers', () => {
  it('preserves aspect ratio while centering a portrait plan', () => {
    expect(computeLetterboxRect(200, 400)).toEqual({ left: 128, top: 0, width: 256, height: 512 })
  })

  it('selects the strongest class independently for every pixel', () => {
    const logits = [
      8, 0, 0,
      0, 7, 0,
      0, 0, 9,
      1, 2, 1,
    ]
    expect([...argmaxClasses(logits, 4, 3)]).toEqual([0, 1, 2])
  })
})
