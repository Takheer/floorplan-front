import { describe, expect, it } from 'vitest'
import { groupableVisibleRooms, groupVisibleRoomsIntoApartment, ungroupApartment } from './roomGrouping'
import type { Apartment } from './types'

const room = (id: string, x: number, visible = true): Apartment => ({
  id,
  name: id,
  color: '#A0DFFE',
  opacity: 1,
  visible,
  polygons: [[{ x, y: 0 }, { x: x + 10, y: 0 }, { x: x + 10, y: 10 }, { x, y: 10 }]],
})

const customRoom = (id: string, polygon: Apartment['polygons'][number]): Apartment => ({
  id,
  name: id,
  color: '#A0DFFE',
  opacity: 1,
  visible: true,
  polygons: [polygon],
})

describe('room grouping helpers', () => {
  it('counts only visible ungrouped single-polygon rooms', () => {
    const grouped = { ...room('grouped', 40), rooms: [room('nested', 40)] }
    const multiPolygon = { ...room('multi', 60), polygons: [room('multi-a', 60).polygons[0], room('multi-b', 80).polygons[0]] }

    expect(groupableVisibleRooms([room('a', 0), room('hidden', 20, false), grouped, multiPolygon])).toEqual([room('a', 0)])
  })

  it('does not group fewer than two visible rooms', () => {
    expect(groupVisibleRoomsIntoApartment([room('a', 0), room('hidden', 20, false)], 1)).toEqual({ ok: false, reason: 'not-enough-rooms' })
  })

  it('groups visible rooms into an apartment envelope and preserves list position', () => {
    const other = room('other', 80, false)
    const result = groupVisibleRoomsIntoApartment([
      other,
      customRoom('a', [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 20 }, { x: 0, y: 20 }]),
      customRoom('b', [{ x: 10, y: 10 }, { x: 20, y: 10 }, { x: 20, y: 20 }, { x: 10, y: 20 }]),
    ], 0.5, 7)

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.apartments).toHaveLength(2)
    expect(result.apartments[0]).toBe(other)
    expect(result.apartment.name).toBe('Квартира 7')
    expect(result.apartment.opacity).toBe(0.5)
    expect(result.apartment.rooms?.map(item => item.id)).toEqual(['a', 'b'])
    expect(result.apartment.polygons[0]).toEqual([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 20, y: 10 }, { x: 20, y: 20 }, { x: 0, y: 20 }])
    expect(result.apartments[1]).toEqual(result.apartment)
  })

  it('returns rooms to the top level when ungrouping', () => {
    const result = groupVisibleRoomsIntoApartment([room('a', 0), room('b', 20), room('other', 80, false)], 1)
    expect(result.ok).toBe(true)
    if (!result.ok) return

    const ungrouped = ungroupApartment(result.apartments, result.apartment.id)

    expect(ungrouped?.apartments.map(item => item.id)).toEqual(['a', 'b', 'other'])
    expect(ungrouped?.rooms.map(item => item.id)).toEqual(['a', 'b'])
  })

  it('builds a single apartment contour for rooms separated by a gap', () => {
    const result = groupVisibleRoomsIntoApartment([room('a', 0), room('b', 25), room('other', 80, false)], 1)

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.apartment.polygons).toHaveLength(1)
    expect(result.apartment.rooms?.map(item => item.id)).toEqual(['a', 'b'])
  })

  it('rejects degenerate envelopes', () => {
    const flatRoom = (id: string, x: number): Apartment => ({
      ...room(id, x),
      polygons: [[{ x, y: 0 }, { x: x + 10, y: 0 }, { x: x + 20, y: 0 }]],
    })

    expect(groupVisibleRoomsIntoApartment([flatRoom('a', 0), flatRoom('b', 30)], 1)).toEqual({ ok: false, reason: 'invalid-envelope' })
  })
})
