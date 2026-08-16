import { describe, expect, it } from 'vitest'
import { classifyStructuralWallPixels, detectMonochromeContours } from './detectMonochrome'

function syntheticFourApartmentPlan() {
  const width = 600
  const height = 400
  const data = new Uint8ClampedArray(width * height * 4)
  const paint = (left: number, top: number, right: number, bottom: number, value: number) => {
    for (let y = top; y < bottom; y += 1) for (let x = left; x < right; x += 1) {
      const offset = (y * width + x) * 4
      data[offset] = value; data[offset + 1] = value; data[offset + 2] = value; data[offset + 3] = 255
    }
  }
  paint(20, 20, 580, 380, 255)
  paint(50, 50, 550, 350, 0)
  paint(60, 60, 540, 340, 255)
  paint(60, 170, 540, 180, 0)
  paint(60, 220, 540, 230, 0)
  paint(158, 165, 182, 185, 255)
  paint(408, 165, 432, 185, 255)
  paint(158, 215, 182, 235, 255)
  paint(408, 215, 432, 235, 255)
  paint(295, 60, 305, 170, 0)
  paint(295, 230, 305, 340, 0)
  return { data, width, height }
}

describe('monochrome floor-plan detection', () => {
  it('separates apartments connected through a shared corridor', () => {
    const plan = syntheticFourApartmentPlan()
    const contours = detectMonochromeContours(plan.data, plan.width, plan.height)
    expect(contours).toHaveLength(4)
    expect(Math.max(...contours.flatMap(contour => contour.map(point => point.y)))).toBeLessThanOrEqual(350)
    expect(Math.max(...contours.map(contour => contour.length))).toBeLessThanOrEqual(16)
  })

  it('separates thick structural walls from thin internal partitions', () => {
    const width = 120
    const height = 100
    const walls = new Uint8Array(width * height)
    for (let y = 10; y < 90; y += 1) {
      for (let x = 20; x < 23; x += 1) walls[y * width + x] = 1
      for (let x = 70; x < 80; x += 1) walls[y * width + x] = 1
    }
    const hierarchy = classifyStructuralWallPixels(walls, width, height)
    expect(hierarchy.mask[50 * width + 21]).toBe(0)
    expect(hierarchy.mask[50 * width + 75]).toBe(1)
  })
})
