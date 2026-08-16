import { afterEach, describe, expect, it, vi } from 'vitest'
import { exportApartmentMask, exportComposite, exportIndexMask } from './exporters'
import type { Apartment } from './types'

const apartment: Apartment = {
  id: 'a-1', name: '42', color: '#4C8DFF', opacity: 0.35, visible: true,
  polygons: [
    [{ x: 10, y: 10 }, { x: 100, y: 10 }, { x: 60, y: 40 }, { x: 100, y: 100 }, { x: 10, y: 100 }],
    [{ x: 110, y: 110 }, { x: 140, y: 110 }, { x: 140, y: 140 }, { x: 110, y: 140 }],
  ],
}

function mockCanvas() {
  const context = {
    save: vi.fn(), restore: vi.fn(), fillRect: vi.fn(), drawImage: vi.fn(), beginPath: vi.fn(),
    moveTo: vi.fn(), lineTo: vi.fn(), closePath: vi.fn(), fill: vi.fn(),
    fillStyle: '', globalAlpha: 1, globalCompositeOperation: 'source-over',
  }
  const canvas = {
    width: 0, height: 0,
    getContext: vi.fn(() => context),
    toBlob: vi.fn((callback: (blob: Blob) => void, type: string) => callback(new Blob(['image'], { type }))),
  }
  vi.spyOn(document, 'createElement').mockReturnValue(canvas as unknown as HTMLCanvasElement)
  return { canvas, context }
}

afterEach(() => vi.restoreAllMocks())

describe('image exporters', () => {
  it('renders a composite at the exact source resolution', async () => {
    const { canvas, context } = mockCanvas()
    const image = { naturalWidth: 1200, naturalHeight: 800 } as HTMLImageElement
    const blob = await exportComposite(image, [apartment], 'multiply', 'png')
    expect([canvas.width, canvas.height]).toEqual([1200, 800])
    expect(context.drawImage).toHaveBeenCalledWith(image, 0, 0)
    expect(context.fill).toHaveBeenCalledTimes(1)
    expect(context.fill).toHaveBeenCalledWith('nonzero')
    expect(blob.type).toBe('image/png')
  })

  it('renders a selected apartment mask at the source resolution', async () => {
    const { canvas, context } = mockCanvas()
    await exportApartmentMask(1600, 1200, apartment)
    expect([canvas.width, canvas.height]).toEqual([1600, 1200])
    expect(context.fillRect).toHaveBeenCalledWith(0, 0, 1600, 1200)
    expect(context.fill).toHaveBeenCalledTimes(1)
  })

  it('rejects index masks above the 8-bit apartment limit', async () => {
    await expect(exportIndexMask(10, 10, Array.from({ length: 256 }, (_, index) => ({ ...apartment, id: `a-${index}` })))).rejects.toThrow('255')
  })
})
