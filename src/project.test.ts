import { describe, expect, it } from 'vitest'
import { createApartment, imageDimensionsMatch, imageFileMatches, validateProject } from './project'
import type { ProjectFile } from './types'

const validProject: ProjectFile = {
  version: 1,
  image: { fileName: 'plan.png', width: 1600, height: 1200 },
  settings: { defaultOpacity: 0.35, blendMode: 'multiply' },
  apartments: [{ id: 'a-1', name: '42', color: '#4C8DFF', opacity: 0.35, visible: true, polygons: [[{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 5, y: 8 }]] }],
}

describe('project format', () => {
  it('round-trips valid version 1 data', () => {
    expect(validateProject(JSON.parse(JSON.stringify(validProject)))).toEqual(validProject)
  })
  it('round-trips grouped apartments with nested rooms', () => {
    const grouped = structuredClone(validProject)
    grouped.apartments[0].rooms = [
      { id: 'room-1', name: 'Комната 1', color: '#A0DFFE', opacity: 1, visible: true, polygons: [[{ x: 1, y: 1 }, { x: 4, y: 1 }, { x: 4, y: 4 }]] },
      { id: 'room-2', name: 'Комната 2', color: '#A0DFFE', opacity: 1, visible: true, polygons: [[{ x: 5, y: 5 }, { x: 9, y: 5 }, { x: 9, y: 9 }]] },
    ]

    expect(validateProject(JSON.parse(JSON.stringify(grouped)))).toEqual(grouped)
  })
  it('rejects polygons with fewer than three vertices', () => {
    const broken = structuredClone(validProject)
    broken.apartments[0].polygons[0] = [{ x: 0, y: 0 }, { x: 1, y: 1 }]
    expect(() => validateProject(broken)).toThrow('Некорректный контур')
  })
  it('rejects malformed nested rooms', () => {
    const broken = structuredClone(validProject)
    broken.apartments[0].rooms = [
      { id: 'room-1', name: 'Комната 1', color: '#A0DFFE', opacity: 1, visible: true, polygons: [[{ x: 1, y: 1 }, { x: 4, y: 1 }]] },
    ]

    expect(() => validateProject(broken)).toThrow('Некорректный контур')
  })
  it('creates stable, unique apartment ids', () => {
    expect(createApartment(1).id).not.toBe(createApartment(2).id)
  })
  it('uses the requested pale blue default fill', () => {
    const apartment = createApartment(1, 1)
    expect(apartment.color).toBe('#A0DFFE')
    expect(apartment.opacity).toBe(1)
  })
  it('distinguishes the exact source file from another valid plan', () => {
    const source = validProject.image
    expect(imageFileMatches(source, 'plan.png', 1600, 1200)).toBe(true)
    expect(imageFileMatches(source, 'another-plan.png', 1600, 1200)).toBe(false)
    expect(imageDimensionsMatch(source, 1200, 800)).toBe(false)
  })
})
