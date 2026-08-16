import { describe, expect, it } from 'vitest'
import { isSupportedPlanFile, sanitizeSvgText } from './svgPlan'
import { buildGenericStructuralSvg, buildStructuralSvg, createStructuralDetectionFrame } from './svgPreprocess'

describe('SVG floor plans', () => {
  it('accepts SVG by MIME type or extension', () => {
    expect(isSupportedPlanFile({ name: 'plan.svg', type: '' })).toBe(true)
    expect(isSupportedPlanFile({ name: 'plan', type: 'image/svg+xml' })).toBe(true)
    expect(isSupportedPlanFile({ name: 'notes.txt', type: 'text/plain' })).toBe(false)
  })

  it('keeps internal references and removes active content', () => {
    const safe = sanitizeSvgText('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 2000.865 715.794"><defs><path id="wall" d="M0 0h10"/></defs><script>alert(1)</script><use href="#wall" onclick="alert(2)"/></svg>')
    expect(safe).toContain('href="#wall"')
    expect(safe).toContain('width="2000.865"')
    expect(safe).toContain('height="715.794"')
    expect(safe).not.toContain('<script')
    expect(safe).not.toContain('onclick')
  })

  it('rejects external images and styles', () => {
    expect(() => sanitizeSvgText('<svg xmlns="http://www.w3.org/2000/svg"><image href="https://example.com/plan.png"/></svg>')).toThrow('внешний ресурс')
    expect(() => sanitizeSvgText('<svg xmlns="http://www.w3.org/2000/svg"><style>.x{fill:url(https://example.com/a)}</style></svg>')).toThrow('внешний ресурс')
  })

  it('keeps the structural layers needed to close room openings', () => {
    const result = buildStructuralSvg('<svg xmlns="http://www.w3.org/2000/svg"><g id="Мебель"><path/></g><g id="Перегородки"><path id="wall"/></g><g id="_x21__x21__x21__Окна_x2C__двери"><path id="door"/></g></svg>')
    expect(result).toContain('id="wall"')
    expect(result).toContain('id="door"')
    expect(result).not.toContain('Мебель')
  })

  it('builds a generic wall drawing when named Illustrator layers are absent', () => {
    const result = buildGenericStructuralSvg('<svg xmlns="http://www.w3.org/2000/svg"><path id="background" d="M0 0h100v100z"/><g id="mebel"><rect width="10" height="10"/></g><g id="floor"><path id="wall" d="M10 10h80v80h-80z"/></g><text>42</text></svg>')
    expect(result).toContain('id="wall"')
    expect(result).not.toContain('background')
    expect(result).not.toContain('mebel')
    expect(result).not.toContain('<text')
  })

  it('closes the exterior of a structural SVG frame', () => {
    const pixels = new Uint8ClampedArray(5 * 5 * 4)
    const setDark = (x: number, y: number) => {
      const offset = (y * 5 + x) * 4
      pixels[offset + 3] = 255
    }
    setDark(1, 1); setDark(3, 1); setDark(1, 3); setDark(3, 3)
    const frame = createStructuralDetectionFrame(pixels, 5, 5)
    expect(frame.data[0]).toBe(0)
    expect(frame.data[(2 * 5 + 2) * 4]).toBe(255)
    expect(frame.data[(1 * 5 + 1) * 4]).toBe(0)
  })
})
