import type { Apartment, Point } from './types'

export type FloorPlanRoom = {
  id: string
  type?: string | null
  polygon: Point[]
  confidence?: number | null
}

export type FloorPlan = {
  width: number
  height: number
  vertices: Array<Point & { id: string }>
  walls: Array<{
    id: string
    start_vertex_id: string
    end_vertex_id: string
    thickness: number
    external?: boolean | null
  }>
  rooms: FloorPlanRoom[]
  openings: Array<{
    id: string
    type: 'door' | 'window'
    wall_id: string
    offset: number
    width: number
    confidence?: number | null
  }>
  objects: Array<{
    id: string
    type: string
    x: number
    y: number
    width: number
    height: number
    rotation?: number | null
    confidence?: number | null
  }>
  metadata?: Record<string, unknown>
}

type FastApiError = {
  detail?: unknown
}

const SERVER_ROOM_COLOR = '#A0DFFE'

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isPoint(value: unknown): value is Point {
  return isObject(value) && Number.isFinite(value.x) && Number.isFinite(value.y)
}

function isVertex(value: unknown): value is Point & { id: string } {
  return isObject(value) && typeof value.id === 'string' && Number.isFinite(value.x) && Number.isFinite(value.y)
}

function formatFastApiDetail(detail: unknown) {
  if (typeof detail === 'string') return detail
  if (Array.isArray(detail)) {
    return detail
      .map(item => isObject(item) && typeof item.msg === 'string' ? item.msg : null)
      .filter(Boolean)
      .join(', ')
  }
  return ''
}

function floorplanApiBaseUrl() {
  return (import.meta.env.VITE_FLOORPLAN_API_URL ?? '').replace(/\/+$/, '')
}

export function floorplanParseEndpoint() {
  const baseUrl = floorplanApiBaseUrl()
  if (!baseUrl) throw new Error('Не задан VITE_FLOORPLAN_API_URL')
  return `${baseUrl}/api/v1/floorplans/parse`
}

export function validateFloorPlan(value: unknown): FloorPlan {
  if (!isObject(value) || !Number.isFinite(value.width) || !Number.isFinite(value.height) || !Array.isArray(value.rooms)) {
    throw new Error('Некорректный ответ сервера')
  }

  const rooms: FloorPlanRoom[] = value.rooms.map((room, index) => {
    if (!isObject(room) || typeof room.id !== 'string' || !Array.isArray(room.polygon)) {
      throw new Error(`Некорректная комната ${index + 1}`)
    }
    return {
      id: room.id,
      type: typeof room.type === 'string' || room.type === null ? room.type : undefined,
      polygon: room.polygon.filter(isPoint).map(({ x, y }) => ({ x, y })),
      ...(Number.isFinite(room.confidence) ? { confidence: Number(room.confidence) } : {}),
    }
  })

  return {
    width: Number(value.width),
    height: Number(value.height),
    vertices: Array.isArray(value.vertices) ? value.vertices.filter(isVertex) : [],
    walls: Array.isArray(value.walls) ? value.walls as FloorPlan['walls'] : [],
    rooms,
    openings: Array.isArray(value.openings) ? value.openings as FloorPlan['openings'] : [],
    objects: Array.isArray(value.objects) ? value.objects as FloorPlan['objects'] : [],
    metadata: isObject(value.metadata) ? value.metadata : {},
  }
}

export async function parseFloorplan(file: File): Promise<FloorPlan> {
  const form = new FormData()
  form.append('file', file)

  const response = await fetch(floorplanParseEndpoint(), { method: 'POST', body: form })
  if (!response.ok) {
    let message = `Сервер вернул ${response.status}`
    try {
      const payload = await response.json() as FastApiError
      const detail = formatFastApiDetail(payload.detail)
      if (detail) message = detail
    } catch { /* Ответ ошибки может быть не JSON. */ }
    throw new Error(message)
  }

  return validateFloorPlan(await response.json())
}

export function floorPlanRoomsToApartments(floorPlan: Pick<FloorPlan, 'rooms'>): Apartment[] {
  return floorPlan.rooms
    .filter(room => room.polygon.length >= 3)
    .map((room, index) => ({
      id: `apartment-detected-server-${room.id}`,
      name: room.type ?? `Комната ${index + 1}`,
      color: SERVER_ROOM_COLOR,
      opacity: 1,
      visible: false,
      polygons: [room.polygon],
    }))
}
