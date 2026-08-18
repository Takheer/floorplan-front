import { buildApartmentEnvelope } from './geometryEdit'
import { createApartment } from './project'
import type { Apartment } from './types'

export type RoomGroupingResult =
  | { ok: true; apartments: Apartment[]; apartment: Apartment; rooms: Apartment[] }
  | { ok: false; reason: 'not-enough-rooms' | 'invalid-envelope' }

export const hasNestedRooms = (apartment: Apartment) => Boolean(apartment.rooms?.length)
export const isGroupableVisibleRoom = (apartment: Apartment) => apartment.visible && !hasNestedRooms(apartment) && apartment.polygons.length === 1
export const groupableVisibleRooms = (apartments: Apartment[]) => apartments.filter(isGroupableVisibleRoom)

export function groupVisibleRoomsIntoApartment(apartments: Apartment[], opacity: number, apartmentNumber = apartments.length + 1): RoomGroupingResult {
  const rooms = groupableVisibleRooms(apartments)
  if (rooms.length < 2) return { ok: false, reason: 'not-enough-rooms' }

  const polygons = buildApartmentEnvelope(rooms.map(room => room.polygons[0]))
  if (!polygons.length) return { ok: false, reason: 'invalid-envelope' }

  const groupedIds = new Set(rooms.map(room => room.id))
  const firstGroupedIndex = apartments.findIndex(apartment => groupedIds.has(apartment.id))
  const apartment = {
    ...createApartment(apartmentNumber, opacity),
    polygons,
    rooms: rooms.map(room => ({ ...room })),
    visible: true,
  }
  const nextApartments = apartments.flatMap((item, index) => {
    if (!groupedIds.has(item.id)) return [item]
    return index === firstGroupedIndex ? [apartment] : []
  })

  return { ok: true, apartments: nextApartments, apartment, rooms }
}

export function ungroupApartment(apartments: Apartment[], apartmentId: string) {
  const apartment = apartments.find(item => item.id === apartmentId)
  if (!apartment?.rooms?.length) return null
  const rooms = apartment.rooms.map(room => ({ ...room }))
  return {
    apartments: apartments.flatMap(item => item.id === apartmentId ? rooms : [item]),
    rooms,
  }
}
