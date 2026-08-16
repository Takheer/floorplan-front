import type { Apartment, BlendMode } from './types'

function drawApartments(ctx: CanvasRenderingContext2D, apartments: Apartment[], blendMode: BlendMode) {
  ctx.save()
  ctx.globalCompositeOperation = blendMode === 'multiply' ? 'multiply' : 'source-over'
  apartments.filter(apartment => apartment.visible).forEach(apartment => {
    ctx.fillStyle = apartment.color
    ctx.globalAlpha = apartment.opacity
    ctx.beginPath()
    apartment.polygons.forEach(points => {
      points.forEach((point, index) => index ? ctx.lineTo(point.x, point.y) : ctx.moveTo(point.x, point.y))
      ctx.closePath()
    })
    ctx.fill('nonzero')
  })
  ctx.restore()
}

const canvasToBlob = (canvas: HTMLCanvasElement, type: string, quality?: number) =>
  new Promise<Blob>((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('Не удалось создать изображение')), type, quality))

export async function exportComposite(image: HTMLImageElement, apartments: Apartment[], blendMode: BlendMode, format: 'png' | 'jpeg', quality = 0.92) {
  const canvas = document.createElement('canvas')
  canvas.width = image.naturalWidth
  canvas.height = image.naturalHeight
  const ctx = canvas.getContext('2d')!
  if (format === 'jpeg') {
    ctx.fillStyle = '#fff'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
  }
  ctx.drawImage(image, 0, 0)
  drawApartments(ctx, apartments, blendMode)
  return canvasToBlob(canvas, `image/${format}`, format === 'jpeg' ? quality : undefined)
}

export async function exportApartmentMask(width: number, height: number, apartment: Apartment) {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')!
  ctx.fillStyle = '#000'
  ctx.fillRect(0, 0, width, height)
  ctx.fillStyle = '#fff'
  ctx.beginPath()
  apartment.polygons.forEach(points => {
    points.forEach((point, index) => index ? ctx.lineTo(point.x, point.y) : ctx.moveTo(point.x, point.y))
    ctx.closePath()
  })
  ctx.fill('nonzero')
  return canvasToBlob(canvas, 'image/png')
}

export async function exportIndexMask(width: number, height: number, apartments: Apartment[]) {
  if (apartments.length > 255) throw new Error('Индексная маска поддерживает до 255 квартир')
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')!
  ctx.fillStyle = '#000'
  ctx.fillRect(0, 0, width, height)
  apartments.forEach((apartment, index) => {
    const value = index + 1
    ctx.fillStyle = `rgb(${value},${value},${value})`
    ctx.beginPath()
    apartment.polygons.forEach(points => {
      points.forEach((point, pointIndex) => pointIndex ? ctx.lineTo(point.x, point.y) : ctx.moveTo(point.x, point.y))
      ctx.closePath()
    })
    ctx.fill('nonzero')
  })
  return canvasToBlob(canvas, 'image/png')
}
