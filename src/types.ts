export type Point = { x: number; y: number }
export type BlendMode = 'normal' | 'multiply'

export type Apartment = {
  id: string
  name: string
  color: string
  opacity: number
  visible: boolean
  polygons: Point[][]
}

export type ImageInfo = {
  fileName: string
  width: number
  height: number
}

export type ProjectFile = {
  version: 1
  image: ImageInfo
  settings: {
    defaultOpacity: number
    blendMode: BlendMode
  }
  apartments: Apartment[]
}

export type Mode = 'move' | 'draw' | 'edit'
