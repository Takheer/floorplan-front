import type { Apartment, ImageInfo, Point, ProjectFile } from './types'

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const isPoint = (value: unknown): value is Point =>
  isObject(value) && Number.isFinite(value.x) && Number.isFinite(value.y)

export function validateProject(value: unknown): ProjectFile {
  if (!isObject(value) || value.version !== 1) throw new Error('Поддерживается только версия проекта 1')
  const image = value.image
  const settings = value.settings
  if (!isObject(image) || typeof image.fileName !== 'string' || !Number.isFinite(image.width) || !Number.isFinite(image.height) || Number(image.width) <= 0 || Number(image.height) <= 0) {
    throw new Error('Некорректные сведения об исходном изображении')
  }
  if (!isObject(settings) || !Number.isFinite(settings.defaultOpacity) || !['normal', 'multiply'].includes(String(settings.blendMode))) {
    throw new Error('Некорректные настройки проекта')
  }
  if (!Array.isArray(value.apartments)) throw new Error('В проекте отсутствует список квартир')
  const ids = new Set<string>()
  const validateApartment = (item: unknown, index: number, scope: string, allowRooms: boolean): Apartment => {
    if (!isObject(item) || typeof item.id !== 'string' || !item.id || typeof item.name !== 'string' || typeof item.color !== 'string' || typeof item.visible !== 'boolean' || !Number.isFinite(item.opacity) || Number(item.opacity) < 0 || Number(item.opacity) > 1 || !Array.isArray(item.polygons)) {
      throw new Error(`Некорректные данные ${scope} ${index + 1}`)
    }
    if (ids.has(item.id)) throw new Error(`Повторяющийся идентификатор: ${item.id}`)
    ids.add(item.id)
    const polygons = item.polygons.map((polygon, polygonIndex) => {
      if (!Array.isArray(polygon) || polygon.length < 3 || !polygon.every(isPoint)) {
        throw new Error(`Некорректный контур ${polygonIndex + 1} ${scope} ${index + 1}`)
      }
      return polygon.map(({ x, y }) => ({ x, y }))
    })
    if (item.rooms !== undefined && (!allowRooms || !Array.isArray(item.rooms))) {
      throw new Error(`Некорректные комнаты ${scope} ${index + 1}`)
    }
    const rooms = Array.isArray(item.rooms)
      ? item.rooms.map((room, roomIndex) => validateApartment(room, roomIndex, 'комнаты', false))
      : undefined
    return { id: item.id, name: item.name, color: item.color, opacity: Number(item.opacity), visible: item.visible, polygons, ...(rooms ? { rooms } : {}) }
  }
  const apartments: Apartment[] = value.apartments.map((item, index) => validateApartment(item, index, 'квартиры', true))
  return {
    version: 1,
    image: { fileName: image.fileName, width: Number(image.width), height: Number(image.height) },
    settings: { defaultOpacity: Number(settings.defaultOpacity), blendMode: settings.blendMode as 'normal' | 'multiply' },
    apartments,
  }
}

export function createApartment(number: number, opacity = 0.35): Apartment {
  const uuid = globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`
  return { id: `apartment-${uuid}`, name: `Квартира ${number}`, color: '#A0DFFE', opacity, visible: true, polygons: [] }
}

export const flattenPoints = (points: Point[]) => points.flatMap(point => [point.x, point.y])

export function imageDimensionsMatch(image: ImageInfo, width: number, height: number) {
  return image.width === width && image.height === height
}

export function imageFileMatches(image: ImageInfo, fileName: string, width: number, height: number) {
  return image.fileName === fileName && imageDimensionsMatch(image, width, height)
}

export function downloadBlob(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = fileName
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 0)
}
