import type { InferenceSession } from 'onnxruntime-web'
import type { DetectionFrame } from './opencvPreprocess'
import ortMjsUrl from './vendor/ort-wasm-simd-threaded.mjs?url'
import ortWasmUrl from './vendor/ort-wasm-simd-threaded.wasm?url'

const MODEL_SIZE = 512
const MODEL_CLASSES = 4
const IMAGENET_MEAN = [0.485, 0.456, 0.406] as const
const IMAGENET_STD = [0.229, 0.224, 0.225] as const
const MODEL_URL = '/models/cubicasa-walls.onnx'

type Rect = { left: number; top: number; width: number; height: number }
type NeuralRuntime = typeof import('onnxruntime-web/wasm')

let runtimePromise: Promise<NeuralRuntime> | null = null
let sessionPromise: Promise<InferenceSession> | null = null

export function computeLetterboxRect(width: number, height: number, target = MODEL_SIZE): Rect {
  const scale = Math.min(target / width, target / height)
  const innerWidth = Math.max(1, Math.round(width * scale))
  const innerHeight = Math.max(1, Math.round(height * scale))
  return {
    left: Math.floor((target - innerWidth) / 2),
    top: Math.floor((target - innerHeight) / 2),
    width: innerWidth,
    height: innerHeight,
  }
}

export function argmaxClasses(values: ArrayLike<number>, classCount: number, pixelCount: number) {
  if (values.length < classCount * pixelCount) throw new Error('Нейросеть вернула повреждённый результат')
  const result = new Uint8Array(pixelCount)
  for (let pixel = 0; pixel < pixelCount; pixel += 1) {
    let bestClass = 0
    let bestValue = Number(values[pixel])
    for (let classIndex = 1; classIndex < classCount; classIndex += 1) {
      const value = Number(values[classIndex * pixelCount + pixel])
      if (value > bestValue) { bestValue = value; bestClass = classIndex }
    }
    result[pixel] = bestClass
  }
  return result
}

function findPlanRoi(data: Uint8ClampedArray, width: number, height: number): Rect {
  let left = width
  let top = height
  let right = -1
  let bottom = -1
  let lightPixels = 0
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const offset = (y * width + x) * 4
      if (Math.min(data[offset], data[offset + 1], data[offset + 2]) < 225) continue
      lightPixels += 1
      left = Math.min(left, x); right = Math.max(right, x)
      top = Math.min(top, y); bottom = Math.max(bottom, y)
    }
  }
  if (right < left || lightPixels < width * height * 0.08) return { left: 0, top: 0, width, height }
  const padding = Math.max(2, Math.round(Math.min(width, height) * 0.004))
  const roi = {
    left: Math.max(0, left - padding),
    top: Math.max(0, top - padding),
    width: Math.min(width, right + 1 + padding) - Math.max(0, left - padding),
    height: Math.min(height, bottom + 1 + padding) - Math.max(0, top - padding),
  }
  return roi.width * roi.height > width * height * 0.97 ? { left: 0, top: 0, width, height } : roi
}

async function loadRuntime() {
  runtimePromise ??= import('onnxruntime-web/wasm').then(runtime => {
    runtime.env.wasm.numThreads = 1
    runtime.env.wasm.proxy = false
    runtime.env.wasm.wasmPaths = {
      mjs: new URL(ortMjsUrl, window.location.href).href,
      wasm: new URL(ortWasmUrl, window.location.href).href,
    }
    return runtime
  })
  return runtimePromise
}

export async function loadNeuralModel() {
  const runtime = await loadRuntime()
  sessionPromise ??= runtime.InferenceSession.create(MODEL_URL, {
    executionProviders: ['wasm'],
    graphOptimizationLevel: 'all',
  })
  try {
    return await sessionPromise
  } catch (error) {
    sessionPromise = null
    throw error
  }
}

function createAnalysisCanvas(image: HTMLImageElement) {
  const height = Math.min(760, image.naturalHeight)
  const width = Math.max(1, Math.round(image.naturalWidth * height / image.naturalHeight))
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext('2d', { willReadFrequently: true })!
  context.fillStyle = '#ffffff'
  context.fillRect(0, 0, width, height)
  context.drawImage(image, 0, 0, width, height)
  return { canvas, context, width, height }
}

function prepareTensorData(source: HTMLCanvasElement, roi: Rect, letterbox: Rect) {
  const canvas = document.createElement('canvas')
  canvas.width = MODEL_SIZE
  canvas.height = MODEL_SIZE
  const context = canvas.getContext('2d', { willReadFrequently: true })!
  context.fillStyle = `rgb(${IMAGENET_MEAN.map(value => Math.round(value * 255)).join(',')})`
  context.fillRect(0, 0, MODEL_SIZE, MODEL_SIZE)
  context.drawImage(source, roi.left, roi.top, roi.width, roi.height, letterbox.left, letterbox.top, letterbox.width, letterbox.height)
  const pixels = context.getImageData(0, 0, MODEL_SIZE, MODEL_SIZE).data
  const plane = MODEL_SIZE * MODEL_SIZE
  const input = new Float32Array(plane * 3)
  for (let pixel = 0; pixel < plane; pixel += 1) {
    const offset = pixel * 4
    for (let channel = 0; channel < 3; channel += 1) {
      input[channel * plane + pixel] = (pixels[offset + channel] / 255 - IMAGENET_MEAN[channel]) / IMAGENET_STD[channel]
    }
  }
  return input
}

function restoreStructuralFrame(classes: Uint8Array, width: number, height: number, roi: Rect, letterbox: Rect): DetectionFrame {
  const maskCanvas = document.createElement('canvas')
  maskCanvas.width = MODEL_SIZE
  maskCanvas.height = MODEL_SIZE
  const maskContext = maskCanvas.getContext('2d')!
  const maskImage = maskContext.createImageData(MODEL_SIZE, MODEL_SIZE)
  for (let pixel = 0; pixel < classes.length; pixel += 1) {
    const offset = pixel * 4
    // wall=1 and window=3 are barriers; door=2 remains an opening.
    const tone = classes[pixel] === 1 || classes[pixel] === 3 ? 0 : 255
    maskImage.data[offset] = tone
    maskImage.data[offset + 1] = tone
    maskImage.data[offset + 2] = tone
    maskImage.data[offset + 3] = 255
  }
  maskContext.putImageData(maskImage, 0, 0)

  const output = document.createElement('canvas')
  output.width = width
  output.height = height
  const outputContext = output.getContext('2d', { willReadFrequently: true })!
  outputContext.fillStyle = '#ffffff'
  outputContext.fillRect(0, 0, width, height)
  outputContext.imageSmoothingEnabled = false
  outputContext.drawImage(maskCanvas, letterbox.left, letterbox.top, letterbox.width, letterbox.height, roi.left, roi.top, roi.width, roi.height)
  return { data: outputContext.getImageData(0, 0, width, height).data, width, height, neuralWalls: true }
}

export async function preprocessWithNeuralModel(image: HTMLImageElement): Promise<DetectionFrame> {
  const session = await loadNeuralModel()
  const runtime = await loadRuntime()
  const analysis = createAnalysisCanvas(image)
  const pixels = analysis.context.getImageData(0, 0, analysis.width, analysis.height).data
  const roi = findPlanRoi(pixels, analysis.width, analysis.height)
  const letterbox = computeLetterboxRect(roi.width, roi.height)
  const input = prepareTensorData(analysis.canvas, roi, letterbox)
  const tensor = new runtime.Tensor('float32', input, [1, 3, MODEL_SIZE, MODEL_SIZE])
  const output = await session.run({ [session.inputNames[0]]: tensor })
  const logits = output[session.outputNames[0]]
  if (!logits || logits.dims.at(-2) !== MODEL_SIZE || logits.dims.at(-1) !== MODEL_SIZE) {
    throw new Error('Нейросеть вернула результат неожиданного размера')
  }
  const classes = argmaxClasses(logits.data as ArrayLike<number>, MODEL_CLASSES, MODEL_SIZE * MODEL_SIZE)
  return restoreStructuralFrame(classes, analysis.width, analysis.height, roi, letterbox)
}
