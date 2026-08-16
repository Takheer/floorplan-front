import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Circle, Group, Image as KonvaImage, Layer, Line, Rect, Shape, Stage } from 'react-konva'
import type Konva from 'konva'
import type { Apartment, BlendMode, ImageInfo, Mode, Point, ProjectFile } from './types'
import { createApartment, downloadBlob, flattenPoints, imageDimensionsMatch, imageFileMatches, validateProject } from './project'
import { exportApartmentMask, exportComposite, exportIndexMask } from './exporters'
import { detectApartments } from './detectApartments'
import { chooseSaferDetection, loadOpenCv, preprocessWithOpenCv } from './opencvPreprocess'
import { createPlanObjectUrl, isSupportedPlanFile, registerSvgPlanSource } from './svgPlan'
import { preprocessSvgLayers } from './svgPreprocess'
import { appendTestEvent, clearActiveTestSession, createTestSession, latestProjectFromSession, loadActiveTestSession, saveActiveTestSession, setTestReference, sha256File, validateTestSession } from './testSession'
import type { TestSession } from './testSession'
import { evaluateAgainstReference } from './referenceEvaluation'
import { loadNeuralModel, preprocessWithNeuralModel } from './neuralPreprocess'

const STORAGE_KEY = 'floor-plan-marker-v1'
const MIN_SCALE = 0.05
const MAX_SCALE = 16
type Selection = { apartmentId: string; polygonIndex: number; vertexIndex?: number } | null
type View = { scale: number; x: number; y: number }

function useElementSize(ref: React.RefObject<HTMLElement | null>) {
  const [size, setSize] = useState({ width: 900, height: 650 })
  useEffect(() => {
    const element = ref.current
    if (!element) return
    const observer = new ResizeObserver(([entry]) => setSize({ width: entry.contentRect.width, height: entry.contentRect.height }))
    observer.observe(element)
    return () => observer.disconnect()
  }, [ref])
  return size
}

const cloneApartments = (apartments: Apartment[]) => structuredClone(apartments)

export default function App() {
  const [image, setImage] = useState<HTMLImageElement | null>(null)
  const [imageInfo, setImageInfo] = useState<ImageInfo | null>(null)
  const [expectedProjectImage, setExpectedProjectImage] = useState<ImageInfo | null>(null)
  const [apartments, setApartments] = useState<Apartment[]>([])
  const [mode, setMode] = useState<Mode>('move')
  const [selection, setSelection] = useState<Selection>(null)
  const [drawing, setDrawing] = useState<Point[]>([])
  const [cursor, setCursor] = useState<Point | null>(null)
  const [view, setView] = useState<View>({ scale: 1, x: 0, y: 0 })
  const [sourceOpacity, setSourceOpacity] = useState(1)
  const [fillsVisible, setFillsVisible] = useState(true)
  const [blendMode, setBlendMode] = useState<BlendMode>('multiply')
  const [defaultOpacity, setDefaultOpacity] = useState(1)
  const [hoveredId, setHoveredId] = useState<string | null>(null)
  const [undoStack, setUndoStack] = useState<Apartment[][]>([])
  const [redoStack, setRedoStack] = useState<Apartment[][]>([])
  const [toast, setToast] = useState('')
  const [dirty, setDirty] = useState(false)
  const [jpgQuality, setJpgQuality] = useState(0.92)
  const [detecting, setDetecting] = useState(false)
  const [useOpenCv, setUseOpenCv] = useState(false)
  const [openCvStatus, setOpenCvStatus] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle')
  const [useNeural, setUseNeural] = useState(false)
  const [neuralStatus, setNeuralStatus] = useState<'idle' | 'loading' | 'ready' | 'fallback' | 'error'>('idle')
  const [neuralDetails, setNeuralDetails] = useState('')
  const [testMode, setTestMode] = useState(false)
  const [testSession, setTestSession] = useState<TestSession | null>(null)
  const [imageSha256, setImageSha256] = useState<string | null>(null)
  const [roomCheckTargetId, setRoomCheckTargetId] = useState<string | null>(null)
  const canvasWrapRef = useRef<HTMLDivElement>(null)
  const imageInputRef = useRef<HTMLInputElement>(null)
  const jsonInputRef = useRef<HTMLInputElement>(null)
  const testInputRef = useRef<HTMLInputElement>(null)
  const dragSnapshotRef = useRef<Apartment[] | null>(null)
  const panStartRef = useRef<{ pointer: Point; view: View } | null>(null)
  const lastDrawClickRef = useRef<{ time: number; x: number; y: number } | null>(null)
  const size = useElementSize(canvasWrapRef)

  const selectedApartment = apartments.find(a => a.id === selection?.apartmentId) ?? null
  const notify = useCallback((message: string) => {
    setToast(message)
    window.setTimeout(() => setToast(current => current === message ? '' : current), 2800)
  }, [])

  const projectSnapshot = useCallback((nextApartments = apartments, info = imageInfo): ProjectFile | undefined => info ? ({
    version: 1,
    image: info,
    settings: { defaultOpacity, blendMode },
    apartments: cloneApartments(nextApartments),
  }) : undefined, [apartments, blendMode, defaultOpacity, imageInfo])

  const recordTestEvent = useCallback((type: string, details?: Record<string, unknown>, nextApartments = apartments, info = imageInfo, hash = imageSha256) => {
    if (!testMode) return
    setTestSession(current => {
      const base = current ?? createTestSession(info ? { ...info, ...(hash ? { sha256: hash } : {}) } : undefined)
      const withImage = info ? { ...base, image: { ...info, ...(hash ? { sha256: hash } : {}) } } : base
      const next = appendTestEvent(withImage, type, details, projectSnapshot(nextApartments, info))
      void saveActiveTestSession(next).catch(() => undefined)
      return next
    })
  }, [apartments, imageInfo, imageSha256, projectSnapshot, testMode])

  const commit = useCallback((next: Apartment[], action = 'project-updated', details?: Record<string, unknown>) => {
    setUndoStack(stack => [...stack.slice(-79), cloneApartments(apartments)])
    setRedoStack([])
    setApartments(next)
    setDirty(true)
    recordTestEvent(action, details, next)
  }, [apartments, recordTestEvent])

  const fitToScreen = useCallback((info = imageInfo) => {
    if (!info || size.width <= 0 || size.height <= 0) return
    const scale = Math.min((size.width - 48) / info.width, (size.height - 48) / info.height)
    setView({ scale, x: (size.width - info.width * scale) / 2, y: (size.height - info.height * scale) / 2 })
  }, [imageInfo, size])

  useEffect(() => {
    const saved = localStorage.getItem(STORAGE_KEY)
    if (!saved) return
    try {
      const project = validateProject(JSON.parse(saved))
      setApartments(project.apartments)
      setImageInfo(project.image)
      setDefaultOpacity(project.settings.defaultOpacity)
      setBlendMode(project.settings.blendMode)
      notify('Последняя разметка восстановлена — выберите исходное изображение')
    } catch { localStorage.removeItem(STORAGE_KEY) }
  }, [notify])

  useEffect(() => {
    void loadActiveTestSession().then(session => {
      if (session) setTestSession(validateTestSession(session))
    }).catch(() => undefined)
  }, [])

  useEffect(() => {
    if (!imageInfo) return
    const project: ProjectFile = { version: 1, image: imageInfo, settings: { defaultOpacity, blendMode }, apartments }
    localStorage.setItem(STORAGE_KEY, JSON.stringify(project))
  }, [apartments, blendMode, defaultOpacity, imageInfo])

  useEffect(() => {
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (!dirty) return
      event.preventDefault()
    }
    window.addEventListener('beforeunload', beforeUnload)
    return () => window.removeEventListener('beforeunload', beforeUnload)
  }, [dirty])

  const pointFromStage = useCallback((stage: Konva.Stage): Point | null => {
    const pointer = stage.getPointerPosition()
    if (!pointer) return null
    return { x: (pointer.x - view.x) / view.scale, y: (pointer.y - view.y) / view.scale }
  }, [view])

  const closeDrawing = useCallback(() => {
    if (!selection || drawing.length < 3) {
      notify('Контур не может содержать меньше трёх точек')
      return
    }
    const next = apartments.map(apartment => apartment.id === selection.apartmentId
      ? { ...apartment, polygons: [...apartment.polygons, drawing] }
      : apartment)
    commit(next, 'polygon-added', { apartmentId: selection.apartmentId, points: drawing.length })
    setDrawing([])
    const apartment = next.find(a => a.id === selection.apartmentId)!
    setSelection({ apartmentId: apartment.id, polygonIndex: apartment.polygons.length - 1 })
    setMode('edit')
    notify('Контур добавлен')
  }, [apartments, commit, drawing, notify, selection])

  const cancelDrawing = useCallback(() => {
    if (!drawing.length) return
    setDrawing([])
    notify('Незавершённый контур отменён')
  }, [drawing.length, notify])

  const undo = useCallback(() => {
    if (!undoStack.length) return
    const previous = undoStack.at(-1)!
    setRedoStack(stack => [...stack, cloneApartments(apartments)])
    setUndoStack(stack => stack.slice(0, -1))
    setApartments(previous)
    setSelection(null)
    setDirty(true)
    recordTestEvent('undo', {}, previous)
  }, [apartments, recordTestEvent, undoStack])

  const redo = useCallback(() => {
    if (!redoStack.length) return
    const next = redoStack.at(-1)!
    setUndoStack(stack => [...stack, cloneApartments(apartments)])
    setRedoStack(stack => stack.slice(0, -1))
    setApartments(next)
    setSelection(null)
    setDirty(true)
    recordTestEvent('redo', {}, next)
  }, [apartments, recordTestEvent, redoStack])

  const deleteApartment = useCallback((id: string) => {
    const apartment = apartments.find(item => item.id === id)
    if (!apartment || !window.confirm(`Удалить «${apartment.name}»?`)) return
    commit(apartments.filter(item => item.id !== id), 'apartment-deleted', { apartmentId: id })
    setSelection(null)
    notify('Квартира удалена')
  }, [apartments, commit, notify])

  const removeVertex = useCallback((apartmentId: string, polygonIndex: number, vertexIndex: number) => {
    const apartment = apartments.find(a => a.id === apartmentId)
    const polygon = apartment?.polygons[polygonIndex]
    if (!apartment || !polygon) return
    if (polygon.length <= 3) return notify('Контур не может содержать меньше трёх точек')
    const next = apartments.map(a => a.id !== apartment.id ? a : {
      ...a,
      polygons: a.polygons.map((p, pi) => pi === polygonIndex ? p.filter((_, vi) => vi !== vertexIndex) : p),
    })
    commit(next, 'vertex-deleted', { apartmentId, polygonIndex, vertexIndex })
    setSelection({ apartmentId, polygonIndex })
  }, [apartments, commit, notify])

  const deleteVertex = useCallback(() => {
    if (!selection || selection.vertexIndex === undefined) return
    removeVertex(selection.apartmentId, selection.polygonIndex, selection.vertexIndex)
  }, [removeVertex, selection])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) return
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'z') {
        event.preventDefault()
        if (event.shiftKey) redo(); else undo()
        return
      }
      if (event.key === 'Enter' && mode === 'draw') { event.preventDefault(); closeDrawing(); return }
      if (event.key === 'Escape') {
        event.preventDefault()
        if (drawing.length) cancelDrawing()
        else if (roomCheckTargetId) { setRoomCheckTargetId(null); notify('Проверка помещений завершена') }
        else setSelection(null)
        return
      }
      if (event.key === 'Backspace' && mode === 'draw') { event.preventDefault(); setDrawing(points => points.slice(0, -1)); return }
      if (event.key === 'Backspace' && mode === 'edit' && selection?.vertexIndex !== undefined) { event.preventDefault(); deleteVertex(); return }
      if (event.key === 'Delete' && selectedApartment) { event.preventDefault(); deleteApartment(selectedApartment.id) }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [cancelDrawing, closeDrawing, deleteApartment, deleteVertex, drawing.length, mode, notify, redo, roomCheckTargetId, selectedApartment, selection?.vertexIndex, undo])

  const runDetection = useCallback((source = image, startsNewProject = false) => {
    if (!source) return notify('Сначала загрузите изображение')
    const hasManualMarkup = apartments.some(apartment => apartment.polygons.length && !apartment.id.startsWith('apartment-detected-'))
    if (!startsNewProject && hasManualMarkup && !window.confirm('Заменить текущую ручную разметку автоматически найденными квартирами?')) return
    setDetecting(true)
    recordTestEvent('detection-started', { openCv: useOpenCv, neural: useNeural, svg: Boolean(source && source === image && imageInfo?.fileName.toLowerCase().endsWith('.svg')) })
    window.setTimeout(() => {
      void (async () => {
        try {
          let detected: Apartment[]
          let engineLabel = 'обычный анализ'
          let engineWarning: string | undefined
          const svgFrame = await preprocessSvgLayers(source)
          if (svgFrame) {
            detected = detectApartments(source, svgFrame)
            engineLabel = svgFrame.svgMode === 'semantic-outline'
              ? 'контур квартиры из SVG'
              : svgFrame.svgMode === 'generic' ? 'универсальная геометрия SVG' : 'структурные слои SVG'
          } else if (useNeural) {
            try {
              const preparedFrame = await preprocessWithNeuralModel(source)
              detected = detectApartments(source, preparedFrame)
              setNeuralStatus('ready')
              setNeuralDetails('')
              engineLabel = 'нейросеть CubiCasa · локально'
            } catch (neuralError) {
              engineWarning = neuralError instanceof Error ? neuralError.message : String(neuralError)
              setNeuralDetails(engineWarning)
              console.warn('CubiCasa не смогла собрать квартиры из карты стен', engineWarning)
              try {
                detected = detectApartments(source)
                setNeuralStatus('fallback')
                engineLabel = 'CubiCasa не собрала квартиры · показан обычный результат'
              } catch (classicError) {
                const classicMessage = classicError instanceof Error ? classicError.message : String(classicError)
                throw new Error(`CubiCasa: ${engineWarning}. Обычный анализ: ${classicMessage}`)
              }
            }
          } else if (useOpenCv) {
            const preparedFrame = await preprocessWithOpenCv(source)
            setOpenCvStatus('ready')
            let classicResult: Apartment[] | null = null
            let enhancedResult: Apartment[] | null = null
            let detectionError: unknown = null
            try { classicResult = detectApartments(source) } catch (error) { detectionError = error }
            try { enhancedResult = detectApartments(source, preparedFrame) } catch (error) { detectionError = error }
            if (classicResult && enhancedResult) {
              const choice = chooseSaferDetection(classicResult, enhancedResult)
              detected = choice.apartments
              engineLabel = choice.used === 'opencv' ? 'OpenCV' : 'OpenCV: сохранён полный результат'
            } else if (enhancedResult) {
              detected = enhancedResult
              engineLabel = 'OpenCV'
            } else if (classicResult) {
              detected = classicResult
              engineLabel = 'OpenCV: использован обычный анализ'
            } else throw detectionError
          } else detected = detectApartments(source)
          const reference = testSession?.reference?.project
          const referenceEvaluation = reference && reference.image.width === source.naturalWidth && reference.image.height === source.naturalHeight
            ? evaluateAgainstReference(detected, reference)
            : null
          const detectionDetails = {
            count: detected.length,
            engine: engineLabel,
            ...(engineWarning ? { neuralWarning: engineWarning } : {}),
            ...(referenceEvaluation ? {
              referenceScore: Number(referenceEvaluation.score.toFixed(4)),
              referenceCount: referenceEvaluation.referenceCount,
              matchedCount: referenceEvaluation.matchedCount,
            } : {}),
          }
          if (startsNewProject) {
            setApartments(detected)
            setUndoStack([])
            setRedoStack([])
            setDirty(true)
            recordTestEvent('detection-completed', detectionDetails, detected)
          } else commit(detected, 'detection-completed', detectionDetails)
          setSelection(null)
          setRoomCheckTargetId(null)
          setMode('move')
          notify(`Найдено квартир: ${detected.length} · ${engineLabel}${referenceEvaluation ? ` · эталон ${Math.round(referenceEvaluation.score * 100)}%` : ''}`)
        } catch (error) {
          if (useOpenCv) setOpenCvStatus('error')
          if (useNeural) setNeuralStatus('error')
          recordTestEvent('detection-error', { message: error instanceof Error ? error.message : String(error) })
          notify(error instanceof Error ? error.message : 'Не удалось определить квартиры')
        } finally { setDetecting(false) }
      })()
    }, 30)
  }, [apartments, commit, image, imageInfo?.fileName, notify, recordTestEvent, testSession?.reference?.project, useNeural, useOpenCv])

  const resetDetection = useCallback(() => {
    if (drawing.length) return notify('Сначала завершите текущий контур')
    const remaining = apartments.filter(apartment => !apartment.id.startsWith('apartment-detected-'))
    if (remaining.length === apartments.length) return
    commit(remaining, 'detection-reset', { removed: apartments.length - remaining.length })
    setSelection(null)
    setRoomCheckTargetId(null)
    setMode('move')
    notify('Автоматическое определение сброшено')
  }, [apartments, commit, drawing.length, notify])

  const toggleOpenCv = async (enabled: boolean) => {
    if (!enabled) {
      setUseOpenCv(false)
      setOpenCvStatus('idle')
      notify('OpenCV выключен — используется обычный анализ')
      return
    }
    setUseNeural(false)
    setNeuralStatus('idle')
    setUseOpenCv(true)
    setOpenCvStatus('loading')
    try {
      await loadOpenCv()
      setOpenCvStatus('ready')
      notify('OpenCV готов. Нажмите «Определить квартиры»')
    } catch {
      setUseOpenCv(false)
      setOpenCvStatus('error')
      notify('Не удалось запустить OpenCV. Обычный анализ остаётся доступен')
    }
  }

  const toggleNeural = async (enabled: boolean) => {
    if (!enabled) {
      setUseNeural(false)
      setNeuralStatus('idle')
      setNeuralDetails('')
      notify('Нейросеть выключена — используется обычный анализ')
      return
    }
    setUseOpenCv(false)
    setOpenCvStatus('idle')
    setUseNeural(true)
    setNeuralStatus('loading')
    setNeuralDetails('')
    try {
      await loadNeuralModel()
      setNeuralStatus('ready')
      notify('Локальная модель готова. Нажмите «Определить квартиры»')
    } catch (error) {
      setUseNeural(false)
      setNeuralStatus('error')
      setNeuralDetails(error instanceof Error ? error.message : String(error))
      console.error('Не удалось загрузить локальную модель', error)
      notify(`Ошибка модели: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  const loadImageFile = async (file?: File) => {
    if (!file) return
    if (!isSupportedPlanFile(file)) return notify('Выберите файл JPG, JPEG, PNG или SVG')
    let fileHash: string | null = null
    try { fileHash = await sha256File(file) } catch { /* Хеш — необязательная диагностическая информация. */ }
    setImageSha256(fileHash)
    let planUrl
    try {
      planUrl = await createPlanObjectUrl(file)
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Не удалось прочитать SVG')
      return
    }
    const { url } = planUrl
    const loaded = new Image()
    loaded.onload = () => {
      URL.revokeObjectURL(url)
      if (planUrl.svgSource) registerSvgPlanSource(loaded, planUrl.svgSource)
      if (expectedProjectImage && !imageDimensionsMatch(expectedProjectImage, loaded.naturalWidth, loaded.naturalHeight)) {
        notify('Размер изображения не совпадает с JSON')
        return
      }

      const matchesImportedProject = expectedProjectImage !== null
      const matchesCurrentProject = imageInfo !== null && imageFileMatches(imageInfo, file.name, loaded.naturalWidth, loaded.naturalHeight)
      const startsNewProject = !matchesImportedProject && !matchesCurrentProject
      const hasExistingMarkup = apartments.some(apartment => apartment.polygons.length > 0)
      if (startsNewProject && (image !== null || hasExistingMarkup) && !window.confirm(`Создать новый проект для «${file.name}»? Текущая разметка будет заменена.`)) return

      if (matchesImportedProject && expectedProjectImage.fileName !== file.name) notify('Имя отличается от JSON, размеры совпадают')
      const info = matchesImportedProject
        ? expectedProjectImage
        : { fileName: file.name, width: loaded.naturalWidth, height: loaded.naturalHeight }

      if (startsNewProject) {
        setApartments([])
        setUndoStack([])
        setRedoStack([])
        setSelection(null)
        setRoomCheckTargetId(null)
        setDrawing([])
        setMode('move')
        setBlendMode('multiply')
        setDefaultOpacity(1)
      }
      setImage(loaded)
      setImageInfo(info)
      setExpectedProjectImage(null)
      setDirty(false)
      recordTestEvent('image-loaded', { fileName: file.name, width: info.width, height: info.height, sha256: fileHash }, startsNewProject ? [] : apartments, info, fileHash)
      window.setTimeout(() => fitToScreen(info), 0)
      notify('Изображение загружено')
      if (startsNewProject || !apartments.some(apartment => apartment.polygons.length)) window.setTimeout(() => runDetection(loaded, startsNewProject), 180)
    }
    loaded.onerror = () => { URL.revokeObjectURL(url); notify('Не удалось прочитать изображение') }
    loaded.src = url
  }

  const createNewApartment = () => {
    if (!image) return notify('Сначала загрузите изображение')
    if (drawing.length) return notify('Сначала завершите текущий контур')
    const apartment = createApartment(apartments.length + 1, defaultOpacity)
    commit([...apartments, apartment], 'apartment-created', { apartmentId: apartment.id })
    setSelection({ apartmentId: apartment.id, polygonIndex: 0 })
    setMode('draw')
  }

  const addPolygon = (apartment: Apartment) => {
    if (drawing.length) return notify('Сначала завершите текущий контур')
    setSelection({ apartmentId: apartment.id, polygonIndex: apartment.polygons.length })
    setDrawing([])
    setMode('draw')
  }

  const updateApartment = (id: string, patch: Partial<Apartment>) => {
    commit(apartments.map(apartment => apartment.id === id ? { ...apartment, ...patch } : apartment), 'apartment-updated', { apartmentId: id, fields: Object.keys(patch) })
  }

  const toggleRoomCheck = (apartment: Apartment) => {
    if (roomCheckTargetId === apartment.id) {
      setRoomCheckTargetId(null)
      notify('Проверка помещений завершена')
      return
    }
    setRoomCheckTargetId(apartment.id)
    setMode('move')
    setFillsVisible(true)
    notify(`Целевая квартира: ${apartment.name}. Кликайте по помещениям на плане`)
  }

  const assignRoomByClick = (sourceId: string, polygonIndex: number) => {
    if (!roomCheckTargetId) return false
    const source = apartments.find(apartment => apartment.id === sourceId)
    const target = apartments.find(apartment => apartment.id === roomCheckTargetId)
    const polygon = source?.polygons[polygonIndex]
    if (!source || !target || !polygon) return true
    const isReviewPool = source.id.startsWith('apartment-detected-review-')
    if (source.id !== target.id && source.polygons.length <= 1 && !isReviewPool) {
      notify('Нельзя забрать последнее помещение у другой квартиры')
      return true
    }

    if (source.id === target.id) {
      if (target.polygons.length <= 1) {
        notify('В квартире должно остаться хотя бы одно помещение')
        return true
      }
      const existingPool = apartments.find(apartment => apartment.id.startsWith('apartment-detected-review-'))
      const pool = existingPool ?? {
        id: `apartment-detected-review-${crypto.randomUUID()}`,
        name: 'Не назначено',
        color: '#A7AFBA',
        opacity: 0.22,
        visible: true,
        polygons: [],
      }
      const next = apartments
        .map(apartment => apartment.id === target.id
          ? { ...apartment, polygons: apartment.polygons.filter((_, index) => index !== polygonIndex) }
          : apartment.id === pool.id ? { ...apartment, polygons: [...apartment.polygons, polygon] } : apartment)
      if (!existingPool) next.push({ ...pool, polygons: [polygon] })
      commit(next, 'room-excluded', { apartmentId: target.id, polygonIndex })
      setSelection({ apartmentId: target.id, polygonIndex: Math.max(0, target.polygons.length - 2) })
      notify('Помещение вынесено в «Не назначено»')
      return true
    }

    const next = apartments
      .map(apartment => apartment.id === source.id
        ? { ...apartment, polygons: apartment.polygons.filter((_, index) => index !== polygonIndex) }
        : apartment.id === target.id ? { ...apartment, polygons: [...apartment.polygons, polygon] } : apartment)
      .filter(apartment => !apartment.id.startsWith('apartment-detected-review-') || apartment.polygons.length > 0)
    commit(next, 'room-assigned', { fromApartmentId: source.id, apartmentId: target.id, polygonIndex })
    setSelection({ apartmentId: target.id, polygonIndex: target.polygons.length })
    notify(`Помещение добавлено в «${target.name}»`)
    return true
  }

  const onStagePointerDown = (event: Konva.KonvaEventObject<PointerEvent>) => {
    if (!image) return
    const stage = event.target.getStage()!
    if (mode === 'move') {
      const pointer = stage.getPointerPosition()
      if (pointer) panStartRef.current = { pointer, view }
    }
  }

  const onCanvasPointerDown = (event: React.PointerEvent<HTMLElement>) => {
    if (!image || mode !== 'draw' || !selection || event.button !== 0) return
    const previous = lastDrawClickRef.current
    const now = Date.now()
    lastDrawClickRef.current = { time: now, x: event.clientX, y: event.clientY }
    if (previous && now - previous.time < 300 && Math.hypot(event.clientX - previous.x, event.clientY - previous.y) < 6) return
    const bounds = event.currentTarget.getBoundingClientRect()
    const point = { x: (event.clientX - bounds.left - view.x) / view.scale, y: (event.clientY - bounds.top - view.y) / view.scale }
    if (!point || point.x < 0 || point.y < 0 || point.x > image.naturalWidth || point.y > image.naturalHeight) return
    const first = drawing[0]
    const closeDistance = first ? Math.hypot(point.x - first.x, point.y - first.y) * view.scale : Infinity
    if (drawing.length >= 3 && closeDistance < 14) return closeDrawing()
    setDrawing(points => [...points, point])
  }

  const onStagePointerMove = (event: Konva.KonvaEventObject<PointerEvent>) => {
    const stage = event.target.getStage()!
    const point = pointFromStage(stage)
    setCursor(point)
    const pointer = stage.getPointerPosition()
    if (mode === 'move' && panStartRef.current && pointer) {
      const { pointer: start, view: initial } = panStartRef.current
      setView({ ...initial, x: initial.x + pointer.x - start.x, y: initial.y + pointer.y - start.y })
    }
  }

  const onWheel = (event: Konva.KonvaEventObject<WheelEvent>) => {
    event.evt.preventDefault()
    const stage = event.target.getStage()!
    const pointer = stage.getPointerPosition()
    if (!pointer) return
    const imagePoint = { x: (pointer.x - view.x) / view.scale, y: (pointer.y - view.y) / view.scale }
    const factor = event.evt.deltaY > 0 ? 0.9 : 1.1
    const scale = Math.max(MIN_SCALE, Math.min(MAX_SCALE, view.scale * factor))
    setView({ scale, x: pointer.x - imagePoint.x * scale, y: pointer.y - imagePoint.y * scale })
  }

  const onDoubleClick = () => { if (mode === 'draw') closeDrawing() }

  const startDragHistory = () => { dragSnapshotRef.current = cloneApartments(apartments) }
  const finishDragHistory = (next: Apartment[], details: Record<string, unknown>) => {
    if (dragSnapshotRef.current) setUndoStack(stack => [...stack.slice(-79), dragSnapshotRef.current!])
    dragSnapshotRef.current = null
    setRedoStack([])
    setApartments(next)
    setDirty(true)
    recordTestEvent('geometry-moved', details, next)
  }

  const moveVertex = (apartmentId: string, polygonIndex: number, vertexIndex: number, point: Point, finished = false) => {
    const next = apartments.map(apartment => apartment.id !== apartmentId ? apartment : {
      ...apartment,
      polygons: apartment.polygons.map((polygon, pi) => pi !== polygonIndex ? polygon : polygon.map((vertex, vi) => vi === vertexIndex ? point : vertex)),
    })
    if (finished) finishDragHistory(next, { kind: 'vertex', apartmentId, polygonIndex, vertexIndex, point }); else setApartments(next)
  }

  const insertVertex = (apartmentId: string, polygonIndex: number, edgeIndex: number, point: Point) => {
    const next = apartments.map(apartment => apartment.id !== apartmentId ? apartment : {
      ...apartment,
      polygons: apartment.polygons.map((polygon, pi) => pi !== polygonIndex ? polygon : [...polygon.slice(0, edgeIndex + 1), point, ...polygon.slice(edgeIndex + 1)]),
    })
    commit(next, 'vertex-added', { apartmentId, polygonIndex, edgeIndex })
    setSelection({ apartmentId, polygonIndex, vertexIndex: edgeIndex + 1 })
  }

  const movePolygon = (apartmentId: string, polygonIndex: number, dx: number, dy: number) => {
    const next = apartments.map(apartment => apartment.id !== apartmentId ? apartment : {
      ...apartment,
      polygons: apartment.polygons.map((polygon, pi) => pi !== polygonIndex ? polygon : polygon.map(point => ({ x: point.x + dx, y: point.y + dy }))),
    })
    finishDragHistory(next, { kind: 'polygon', apartmentId, polygonIndex, dx, dy })
  }

  const saveJson = () => {
    if (!imageInfo) return notify('Сначала загрузите изображение')
    const project: ProjectFile = { version: 1, image: imageInfo, settings: { defaultOpacity, blendMode }, apartments }
    downloadBlob(new Blob([JSON.stringify(project, null, 2)], { type: 'application/json' }), `${imageInfo.fileName.replace(/\.[^.]+$/, '')}-markup.json`)
    setDirty(false)
    notify('Проект сохранён')
  }

  const loadJson = async (file?: File) => {
    if (!file) return
    if (dirty && !window.confirm('Заменить текущую разметку импортированным проектом?')) return
    try {
      const project = validateProject(JSON.parse(await file.text()))
      setApartments(project.apartments)
      setImageInfo(project.image)
      setDefaultOpacity(project.settings.defaultOpacity)
      setBlendMode(project.settings.blendMode)
      setUndoStack([]); setRedoStack([]); setSelection(null); setDrawing([]); setDirty(false)
      recordTestEvent('project-imported', { fileName: file.name }, project.apartments, project.image)
      if (!image || image.naturalWidth !== project.image.width || image.naturalHeight !== project.image.height) {
        setImage(null)
        setExpectedProjectImage(project.image)
        notify('Проект загружен — выберите соответствующее изображение')
        imageInputRef.current?.click()
      } else {
        setExpectedProjectImage(null)
        if (imageInfo?.fileName !== project.image.fileName) notify('Проект загружен; имя открытого изображения отличается, размеры совпадают')
        else notify('Проект загружен')
      }
    } catch (error) { notify(error instanceof Error ? error.message : 'Некорректный JSON') }
  }

  const toggleTestMode = (enabled: boolean) => {
    if (enabled) {
      const session = createTestSession(
        imageInfo ? { ...imageInfo, ...(imageSha256 ? { sha256: imageSha256 } : {}) } : undefined,
        projectSnapshot(),
      )
      setTestSession(session)
      setTestMode(true)
      void saveActiveTestSession(session).catch(() => undefined)
      notify('Тестовый режим включён — действия записываются локально')
      return
    }
    setTestMode(false)
    setTestSession(current => {
      if (!current) return current
      const stopped = appendTestEvent(current, 'session-stopped', {}, projectSnapshot())
      void saveActiveTestSession(stopped).catch(() => undefined)
      return stopped
    })
    notify('Запись тестовой сессии остановлена')
  }

  const exportTestSession = () => {
    if (!testSession) return notify('Сначала включите тестовый режим')
    const baseName = (testSession.image?.fileName ?? 'floor-plan').replace(/\.[^.]+$/, '')
    downloadBlob(new Blob([JSON.stringify(testSession, null, 2)], { type: 'application/json' }), `${baseName}-test-session.json`)
    notify('Тестовый отчёт подготовлен')
  }

  const saveCurrentAsReference = () => {
    const project = projectSnapshot()
    if (!project || !project.apartments.length) return notify('Сначала подготовьте и исправьте разметку')
    setTestSession(current => {
      const base = current ?? createTestSession(
        imageInfo ? { ...imageInfo, ...(imageSha256 ? { sha256: imageSha256 } : {}) } : undefined,
        project,
      )
      const next = setTestReference(base, project)
      void saveActiveTestSession(next).catch(() => undefined)
      return next
    })
    notify(`Эталон сохранён: ${project.apartments.length} квартир`)
  }

  const clearTestSession = () => {
    setTestMode(false)
    setTestSession(null)
    void clearActiveTestSession().catch(() => undefined)
    notify('Тестовая сессия очищена')
  }

  const loadTestSessionFile = async (file?: File) => {
    if (!file) return
    try {
      const session = validateTestSession(JSON.parse(await file.text()))
      const project = latestProjectFromSession(session)
      setTestSession(session)
      setTestMode(false)
      void saveActiveTestSession(session).catch(() => undefined)
      if (project) {
        setApartments(project.apartments)
        setImageInfo(project.image)
        setDefaultOpacity(project.settings.defaultOpacity)
        setBlendMode(project.settings.blendMode)
        setUndoStack([]); setRedoStack([]); setSelection(null); setDrawing([]); setDirty(false)
        if (!image || image.naturalWidth !== project.image.width || image.naturalHeight !== project.image.height) {
          setImage(null)
          setExpectedProjectImage(project.image)
        }
      }
      notify(`Тестовая сессия загружена: ${session.events.length} событий`)
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Не удалось загрузить тестовую сессию')
    }
  }

  const doExport = async (kind: 'png' | 'jpg' | 'mask' | 'index') => {
    if (!image || !imageInfo) return notify('Сначала загрузите изображение')
    try {
      if (kind === 'mask') {
        if (!selectedApartment) return notify('Выберите квартиру')
        downloadBlob(await exportApartmentMask(imageInfo.width, imageInfo.height, selectedApartment), `${selectedApartment.name}-mask.png`)
      } else if (kind === 'index') {
        downloadBlob(await exportIndexMask(imageInfo.width, imageInfo.height, apartments), 'apartments-index-mask.png')
      } else {
        const format = kind === 'jpg' ? 'jpeg' : 'png'
        downloadBlob(await exportComposite(image, apartments, blendMode, format, jpgQuality), `floor-plan-marked.${kind}`)
      }
      notify('Экспорт готов')
    } catch (error) { notify(error instanceof Error ? error.message : 'Ошибка экспорта') }
  }

  const reorder = (id: string, delta: number) => {
    const index = apartments.findIndex(a => a.id === id)
    const target = index + delta
    if (target < 0 || target >= apartments.length) return
    const next = [...apartments]
    ;[next[index], next[target]] = [next[target], next[index]]
    commit(next, 'apartments-reordered', { apartmentId: id, delta })
  }

  const drawnPreview = useMemo(() => cursor && drawing.length ? [...drawing, cursor] : drawing, [cursor, drawing])

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand"><span className="brand-mark">К</span><span>Контур</span></div>
        <div className="toolbar-group">
          <button className="primary" onClick={() => imageInputRef.current?.click()}>Открыть план</button>
          <input ref={imageInputRef} type="file" accept=".jpg,.jpeg,.png,.svg,image/jpeg,image/png,image/svg+xml" hidden onChange={e => { void loadImageFile(e.target.files?.[0]); e.target.value = '' }} />
          <button className="detect-button" onClick={() => runDetection()} disabled={!image || detecting}>{detecting ? 'Анализ…' : 'Определить квартиры'}</button>
          <button className="reset-detection-button" onClick={resetDetection} disabled={detecting || !apartments.some(apartment => apartment.id.startsWith('apartment-detected-'))}>Сбросить определение</button>
          <button onClick={() => fitToScreen()} disabled={!image}>Вписать</button>
        </div>
        <div className="segmented" aria-label="Режим работы">
          <button className={mode === 'move' ? 'active' : ''} onClick={() => { if (!drawing.length || window.confirm('Отменить незавершённый контур?')) { setDrawing([]); setMode('move') } }}>Перемещение</button>
          <button className={mode === 'draw' ? 'active' : ''} onClick={() => selectedApartment ? addPolygon(selectedApartment) : notify('Сначала выберите или создайте квартиру')}>Рисование</button>
          <button className={mode === 'edit' ? 'active' : ''} onClick={() => { if (!drawing.length || window.confirm('Отменить незавершённый контур?')) { setDrawing([]); setMode('edit') } }}>Редактирование</button>
        </div>
        <div className="toolbar-group">
          <button aria-label="Отменить" onClick={undo} disabled={!undoStack.length}>↶</button>
          <button aria-label="Повторить" onClick={redo} disabled={!redoStack.length}>↷</button>
        </div>
        <div className="toolbar-spacer" />
        <div className="toolbar-group">
          <button onClick={saveJson}>Сохранить JSON</button>
          <button onClick={() => jsonInputRef.current?.click()}>Загрузить JSON</button>
          <input ref={jsonInputRef} type="file" accept=".json,application/json" hidden onChange={e => { void loadJson(e.target.files?.[0]); e.target.value = '' }} />
          <details className="export-menu">
            <summary>Экспорт</summary>
            <div className="menu-popover">
              <button onClick={() => void doExport('png')}>PNG с заливкой</button>
              <button onClick={() => void doExport('jpg')}>JPG с заливкой</button>
              <label>Качество JPG <span>{jpgQuality.toFixed(2)}</span><input type="range" min="0.8" max="1" step="0.01" value={jpgQuality} onChange={e => setJpgQuality(Number(e.target.value))} /></label>
              <button onClick={() => void doExport('mask')}>Маска выбранной</button>
              <button onClick={() => void doExport('index')}>Индексная маска</button>
            </div>
          </details>
        </div>
      </header>

      <main className="workspace">
        <section
          className={`canvas-wrap ${mode}`}
          ref={canvasWrapRef}
          onPointerDownCapture={onCanvasPointerDown}
          onDoubleClick={onDoubleClick}
          onDragOver={event => event.preventDefault()}
          onDrop={event => { event.preventDefault(); void loadImageFile(event.dataTransfer.files[0]) }}
        >
          {!image && (
            <div className="empty-state">
              <div className="empty-icon">⌁</div>
              <h1>{expectedProjectImage ? 'Выберите исходник для JSON' : 'Загрузите поэтажный план'}</h1>
              <p>{expectedProjectImage ? `Ожидается ${expectedProjectImage.fileName}, ${expectedProjectImage.width} × ${expectedProjectImage.height} px` : 'Можно открыть любой JPG, PNG или SVG. Для другого плана будет создан новый проект.'}</p>
              <button className="primary large" onClick={() => imageInputRef.current?.click()}>Выбрать JPG, PNG или SVG</button>
              <div className="local-note"><span>✓</span> Изображения и JSON обрабатываются только в вашем браузере и никуда не отправляются</div>
            </div>
          )}
          {image && (
            <Stage
              width={size.width}
              height={size.height}
              onPointerDown={onStagePointerDown}
              onPointerMove={onStagePointerMove}
              onPointerUp={() => { panStartRef.current = null }}
              onPointerLeave={() => { panStartRef.current = null; setCursor(null) }}
              onWheel={onWheel}
            >
              <Layer>
                <Group x={view.x} y={view.y} scaleX={view.scale} scaleY={view.scale}>
                  <Rect width={image.naturalWidth} height={image.naturalHeight} fill="#fff" shadowColor="#000" shadowBlur={20 / view.scale} shadowOpacity={0.25} />
                  <KonvaImage image={image} width={image.naturalWidth} height={image.naturalHeight} opacity={sourceOpacity} listening={false} />
                  {fillsVisible && apartments.map(apartment => {
                    if (!apartment.visible && hoveredId !== apartment.id && !roomCheckTargetId) return null
                    const highlighted = hoveredId === apartment.id
                    const roomCheckTarget = roomCheckTargetId === apartment.id
                    const roomCheckCandidate = Boolean(roomCheckTargetId) && !roomCheckTarget
                    const fillOpacity = roomCheckCandidate ? Math.min(0.2, apartment.opacity) : apartment.visible ? (highlighted ? Math.min(0.75, apartment.opacity + 0.2) : apartment.opacity) : 0.24
                    return (
                      <Group key={apartment.id}>
                        <Shape
                          fill={apartment.color}
                          opacity={fillOpacity}
                          listening={false}
                          globalCompositeOperation={blendMode === 'multiply' ? 'multiply' : 'source-over'}
                          sceneFunc={(context, shape) => {
                            context.beginPath()
                            apartment.polygons.forEach(polygon => {
                              polygon.forEach((point, index) => index ? context.lineTo(point.x, point.y) : context.moveTo(point.x, point.y))
                              context.closePath()
                            })
                            context.fillStrokeShape(shape)
                          }}
                        />
                        {apartment.polygons.map((polygon, polygonIndex) => {
                          const selected = selection?.apartmentId === apartment.id && selection?.polygonIndex === polygonIndex
                          return (
                          <Group key={polygonIndex}>
                        <Line
                          points={flattenPoints(polygon)} closed fill="rgba(0,0,0,0.001)"
                          stroke={selected || highlighted || roomCheckTarget ? '#ffffff' : 'rgba(0,0,0,0)'} strokeWidth={(selected || roomCheckTarget ? 3 : 1.25) / view.scale}
                          lineJoin="round"
                          draggable={!roomCheckTargetId && mode === 'edit' && selected}
                          onClick={event => { event.cancelBubble = true; if (assignRoomByClick(apartment.id, polygonIndex) || mode === 'draw') return; setSelection({ apartmentId: apartment.id, polygonIndex }); if (mode === 'move') setMode('edit') }}
                          onDragStart={startDragHistory}
                          onDragEnd={event => { const node = event.target; movePolygon(apartment.id, polygonIndex, node.x(), node.y()); node.position({ x: 0, y: 0 }) }}
                        />
                        {mode === 'edit' && selected && polygon.map((point, vertexIndex) => {
                          const next = polygon[(vertexIndex + 1) % polygon.length]
                          return (
                            <Group key={vertexIndex}>
                              <Line points={[point.x, point.y, next.x, next.y]} stroke="rgba(255,255,255,0.01)" strokeWidth={16 / view.scale}
                                onClick={event => { event.cancelBubble = true; const stage = event.target.getStage()!; const p = pointFromStage(stage); if (p) insertVertex(apartment.id, polygonIndex, vertexIndex, p) }} />
                              <Circle x={point.x} y={point.y} radius={5.5 / view.scale} fill={selection?.vertexIndex === vertexIndex ? '#ffcb66' : '#fff'} stroke={apartment.color} strokeWidth={2 / view.scale}
                                draggable onPointerDown={event => { event.cancelBubble = true; setSelection({ apartmentId: apartment.id, polygonIndex, vertexIndex }) }}
                                onDragStart={startDragHistory}
                                onDragMove={event => moveVertex(apartment.id, polygonIndex, vertexIndex, { x: event.target.x(), y: event.target.y() })}
                                onDragEnd={event => moveVertex(apartment.id, polygonIndex, vertexIndex, { x: event.target.x(), y: event.target.y() }, true)}
                                onDblClick={event => { event.cancelBubble = true; removeVertex(apartment.id, polygonIndex, vertexIndex) }}
                              />
                            </Group>
                          )
                        })}
                      </Group>
                          )
                        })}
                      </Group>
                    )
                  })}
                  {mode === 'draw' && drawnPreview.length > 0 && (
                    <>
                      <Line points={flattenPoints(drawnPreview)} stroke={selectedApartment?.color ?? '#4C8DFF'} strokeWidth={2.5 / view.scale} dash={[8 / view.scale, 5 / view.scale]} lineJoin="round" />
                      {drawing.map((point, index) => <Circle key={index} x={point.x} y={point.y} radius={(index === 0 ? 7 : 5) / view.scale} fill={index === 0 ? '#ffcb66' : '#fff'} stroke={selectedApartment?.color ?? '#4C8DFF'} strokeWidth={2 / view.scale} listening={false} />)}
                    </>
                  )}
                </Group>
              </Layer>
            </Stage>
          )}
          {image && mode === 'draw' && <div className="mode-hint">Клик — точка · Enter / двойной клик — замкнуть · Esc — отменить</div>}
          {image && roomCheckTargetId && <div className="mode-hint room-check-hint">Клик по голубому помещению — добавить · клик по белому контуру — исключить · Esc — завершить</div>}
        </section>

        <aside className="sidebar">
          <div className="sidebar-header"><div><h2>Квартиры</h2><span>{apartments.length}</span></div><button className="icon-primary" onClick={createNewApartment} title="Новая квартира">＋</button></div>
          <div className="apartment-list">
            {!apartments.length && <div className="list-empty">Создайте квартиру и обведите её контур на плане</div>}
            {apartments.map((apartment, index) => {
              const selected = selection?.apartmentId === apartment.id
              return (
                <div key={apartment.id} className={`apartment-card ${selected ? 'selected' : ''}`} onMouseEnter={() => setHoveredId(apartment.id)} onMouseLeave={() => setHoveredId(null)} onClick={() => { if (!apartment.visible) updateApartment(apartment.id, { visible: true }); setSelection({ apartmentId: apartment.id, polygonIndex: Math.max(0, apartment.polygons.length - 1) }); setMode('edit') }}>
                  <button className="visibility" title={apartment.visible ? 'Скрыть' : 'Показать'} onClick={event => { event.stopPropagation(); updateApartment(apartment.id, { visible: !apartment.visible }) }}>{apartment.visible ? '●' : '○'}</button>
                  <span className="color-dot" style={{ background: apartment.color }} />
                  <div className="card-copy"><strong>{apartment.name}</strong><small>{apartment.polygons.length} {apartment.polygons.length === 1 ? 'полигон' : 'полигонов'}</small></div>
                  <div className="card-actions">
                    <button title="Выше" disabled={index === 0} onClick={e => { e.stopPropagation(); reorder(apartment.id, -1) }}>↑</button>
                    <button title="Ниже" disabled={index === apartments.length - 1} onClick={e => { e.stopPropagation(); reorder(apartment.id, 1) }}>↓</button>
                  </div>
                </div>
              )
            })}
          </div>
          {selectedApartment && (
            <div className="properties">
              <h3>Свойства квартиры</h3>
              <label>Название<input value={selectedApartment.name} onChange={e => updateApartment(selectedApartment.id, { name: e.target.value })} /></label>
              <div className="field-row">
                <label>Цвет<input className="color-input" type="color" value={selectedApartment.color} onChange={e => updateApartment(selectedApartment.id, { color: e.target.value })} /></label>
                <label className="opacity-field">Прозрачность <span>{selectedApartment.opacity.toFixed(2)}</span><input type="range" min="0.05" max="1" step="0.05" value={selectedApartment.opacity} onChange={e => updateApartment(selectedApartment.id, { opacity: Number(e.target.value) })} /></label>
              </div>
              <button className="wide" onClick={() => addPolygon(selectedApartment)}>＋ Добавить полигон</button>
              <button className={`wide room-check-button ${roomCheckTargetId === selectedApartment.id ? 'active' : ''}`} onClick={() => toggleRoomCheck(selectedApartment)}>
                {roomCheckTargetId === selectedApartment.id ? '✓ Проверка помещений включена' : 'Проверять помещения этой квартиры'}
              </button>
              {roomCheckTargetId === selectedApartment.id && <p className="editing-tip">Другие найденные помещения показаны бледно. Клик добавляет их в эту квартиру; повторный клик по её помещению переносит его в «Не назначено».</p>}
              <p className="editing-tip">В редактировании: клик по ребру добавляет вершину, двойной клик по вершине удаляет её.</p>
              <button className="danger wide" onClick={() => deleteApartment(selectedApartment.id)}>Удалить квартиру</button>
            </div>
          )}
          <div className="global-settings">
            <h3>Отображение</h3>
            <label className="switch-row"><span>Показывать заливки</span><input type="checkbox" checked={fillsVisible} onChange={e => setFillsVisible(e.target.checked)} /></label>
            <label>Прозрачность исходника <span>{sourceOpacity.toFixed(2)}</span><input type="range" min="0.1" max="1" step="0.05" value={sourceOpacity} onChange={e => setSourceOpacity(Number(e.target.value))} /></label>
            <label>Смешивание<select value={blendMode} onChange={e => setBlendMode(e.target.value as BlendMode)}><option value="normal">Normal</option><option value="multiply">Multiply</option></select></label>
            <div className="analysis-settings">
              <h3>Распознавание</h3>
              <label className="switch-row opencv-toggle neural-toggle">
                <span><strong>Нейросеть · CubiCasa</strong><small>Локальный эксперимент · модель 93 МБ</small></span>
                <input type="checkbox" checked={useNeural} disabled={detecting || neuralStatus === 'loading'} onChange={e => void toggleNeural(e.target.checked)} />
              </label>
              <div className={`engine-status ${neuralStatus}`}>
                {neuralStatus === 'loading' ? 'Загрузка локальной модели…' : neuralStatus === 'ready' ? 'Готова · исследовательский режим' : neuralStatus === 'fallback' ? 'Маска не собрана · показан обычный результат' : neuralStatus === 'error' ? 'Ошибка модели' : 'Выключена'}
              </div>
              {neuralDetails && <small className="engine-detail">{neuralDetails}</small>}
              <label className="switch-row opencv-toggle">
                <span><strong>OpenCV</strong><small>Экспериментальная предобработка</small></span>
                <input type="checkbox" checked={useOpenCv} disabled={detecting || openCvStatus === 'loading'} onChange={e => void toggleOpenCv(e.target.checked)} />
              </label>
              <div className={`engine-status ${openCvStatus}`}>
                {openCvStatus === 'loading' ? 'Загрузка локального модуля…' : openCvStatus === 'ready' ? 'Готов к анализу' : openCvStatus === 'error' ? 'Ошибка запуска' : 'Обычный анализ'}
              </div>
              <div className="test-tools">
                <label className="switch-row test-toggle">
                  <span><strong>Тестовый режим</strong><small>Локальный журнал действий</small></span>
                  <input type="checkbox" checked={testMode} onChange={event => toggleTestMode(event.target.checked)} />
                </label>
                <div className={`test-record-status ${testMode ? 'recording' : ''}`}>
                  <span>{testMode ? '● Запись' : '○ Запись остановлена'}</span>
                  <span>{testSession?.reference ? '✓ Эталон' : `${testSession?.events.length ?? 0} событий`}</span>
                </div>
                <div className="test-actions">
                  <button className="wide-test" onClick={saveCurrentAsReference} disabled={!imageInfo || !apartments.length}>Зафиксировать эталон</button>
                  <button className="wide-test" onClick={exportTestSession} disabled={!testSession}>Подготовить отчёт</button>
                  <button onClick={() => testInputRef.current?.click()}>Загрузить лог</button>
                  <button onClick={clearTestSession} disabled={!testSession}>Очистить</button>
                </div>
                <input ref={testInputRef} type="file" accept=".json,application/json" hidden onChange={event => { void loadTestSessionFile(event.target.files?.[0]); event.target.value = '' }} />
                <small className="test-privacy">Без изображения и сетевых запросов</small>
              </div>
            </div>
          </div>
        </aside>
      </main>

      <footer className="statusbar">
        <span>{Math.round(view.scale * 100)}%</span><span className="separator" /><span>X: {cursor ? Math.round(cursor.x) : '—'} · Y: {cursor ? Math.round(cursor.y) : '—'}</span><span className="status-spacer" /><span>{imageInfo ? `${imageInfo.width} × ${imageInfo.height} px · ${imageInfo.fileName}` : 'Нет изображения'}</span><span className="local-pill">Локально</span>
      </footer>
      {toast && <div className="toast" role="status">{toast}</div>}
    </div>
  )
}
