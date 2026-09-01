import { describe, expect, it } from 'vitest'
import { shouldUseServerForRaster } from './analysisEngine'

describe('analysis engine routing', () => {
  it('uses the local API only when Raster2Seq is explicitly selected', () => {
    expect(shouldUseServerForRaster('server', true)).toBe(true)
    expect(shouldUseServerForRaster('neural', true)).toBe(false)
    expect(shouldUseServerForRaster('opencv', true)).toBe(false)
    expect(shouldUseServerForRaster('classic', true)).toBe(false)
  })

  it('keeps SVG and other non-raster sources on the browser path', () => {
    expect(shouldUseServerForRaster('server', false)).toBe(false)
  })
})

