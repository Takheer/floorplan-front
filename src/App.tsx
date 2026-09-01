import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Circle, Group, Image as KonvaImage, Layer, Line, Rect, Shape, Stage } from 'react-konva'
import type Konva from 'konva'
import type { Apartment, BlendMode, ImageInfo, Point, ProjectFile } from './types'
import { createApartment, downloadBlob, flattenPoints, imageDimensionsMatch, validateProject } from './project'
import { exportApartmentMask, exportComposite, exportIndexMask } from './exporters'
import { detectApartments } from './detectApartments'
import { loadOpenCv, preprocessWithOpenCv } from './opencvPreprocess'
import { createPlanObjectUrl, isSupportedPlanFile, registerSvgPlanSource } from './svgPlan'
import { preprocessSvgLayers } from './svgPreprocess'
import { appendTestEvent, clearActiveTestSession, createTestSession, latestProjectFromSession, loadActiveTestSession, saveActiveTestSession, setTestReference, sha256File, validateTestSession } from './testSession'
import type { TestSession } from './testSession'
import { evaluateAgainstReference } from './referenceEvaluation'
import { loadNeuralModel, preprocessWithNeuralModel } from './neuralPreprocess'
import { floorPlanRoomsToApartments, parseFloorplan } from './floorplanApi'
import { shouldUseServerForRaster } from './analysisEngine'
import type { AnalysisEngine } from './analysisEngine'
import { buildVertexIndex, canCollapseVertex, collapseVertex, collectCoincidentVertices, findCollapseTarget, moveCoincidentVerticesToPoint, moveEdgeByDelta, snapPointToAxes } from './geometryEdit'
import type { VertexRef } from './geometryEdit'
import { groupableVisibleRooms as collectGroupableVisibleRooms, groupVisibleRoomsIntoApartment, hasNestedRooms, ungroupApartment as ungroupApartmentInList } from './roomGrouping'

const STORAGE_KEY = 'floor-plan-marker-v1'
const MIN_SCALE = 0.05
const MAX_SCALE = 16
const PAN_CLICK_SUPPRESSION_DISTANCE = 4
type Selection = { apartmentId: string; polygonIndex: number; vertexIndex?: number; edgeIndex?: number } | null
type View = { scale: number; x: number; y: number }
type CollapsePreview = { target: VertexRef } | null
type RoomGroupMenu = { x: number; y: number; count: number } | null
const RASTER_PLAN_TYPES = new Set(['image/jpeg', 'image/png'])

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
const isRasterPlanFile = (file: File) => RASTER_PLAN_TYPES.has(file.type)

export default function App() {
  const [image, setImage] = useState<HTMLImageElement | null>(null)
  const [imageInfo, setImageInfo] = useState<ImageInfo | null>(null)
  const [expectedProjectImage, setExpectedProjectImage] = useState<ImageInfo | null>(null)
  const [apartments, setApartments] = useState<Apartment[]>([])
  const [isDrawing, setIsDrawing] = useState(false)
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
  const [serverParsing, setServerParsing] = useState(false)
  const [analysisEngine, setAnalysisEngine] = useState<AnalysisEngine>('server')
  const [openCvStatus, setOpenCvStatus] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle')
  const [neuralStatus, setNeuralStatus] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle')
  const [neuralDetails, setNeuralDetails] = useState('')
  const [testMode, setTestMode] = useState(false)
  const [testSession, setTestSession] = useState<TestSession | null>(null)
  const [imageSha256, setImageSha256] = useState<string | null>(null)
  const [roomCheckTargetId, setRoomCheckTargetId] = useState<string | null>(null)
  const [collapsePreview, setCollapsePreview] = useState<CollapsePreview>(null)
  const [roomGroupMenu, setRoomGroupMenu] = useState<RoomGroupMenu>(null)
  const canvasWrapRef = useRef<HTMLDivElement>(null)
  const imageInputRef = useRef<HTMLInputElement>(null)
  const jsonInputRef = useRef<HTMLInputElement>(null)
  const testInputRef = useRef<HTMLInputElement>(null)
  const dragSnapshotRef = useRef<Apartment[] | null>(null)
  const edgeDragOffsetRef = useRef<Point>({ x: 0, y: 0 })
  const panStartRef = useRef<{ pointer: Point; view: View } | null>(null)
  const ignoreNextPlanClickRef = useRef(false)
  const lastDrawClickRef = useRef<{ time: number; x: number; y: number } | null>(null)
  const serverParseRequestRef = useRef(0)
  const rasterFileRef = useRef<File | null>(null)
  const size = useElementSize(canvasWrapRef)
  const useOpenCv = analysisEngine === 'opencv'
  const useNeural = analysisEngine === 'neural'

  const selectedApartment = apartments.find(a => a.id === selection?.apartmentId) ?? null
  const groupableVisibleRooms = useMemo(() => collectGroupableVisibleRooms(apartments), [apartments])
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
    setIsDrawing(false)
    notify('Контур добавлен')
  }, [apartments, commit, drawing, notify, selection])

  const cancelDrawing = useCallback(() => {
    setDrawing([])
    setIsDrawing(false)
    notify('Незавершённый контур отменён')
  }, [notify])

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
      if (event.key === 'Enter' && isDrawing) { event.preventDefault(); closeDrawing(); return }
      if (event.key === 'Escape') {
        event.preventDefault()
        if (isDrawing) cancelDrawing()
        else if (roomGroupMenu) setRoomGroupMenu(null)
        else if (roomCheckTargetId) { setRoomCheckTargetId(null); notify('Проверка помещений завершена') }
        else setSelection(null)
        return
      }
      if (event.key === 'Backspace' && isDrawing) { event.preventDefault(); setDrawing(points => points.slice(0, -1)); return }
      if (event.key === 'Backspace' && selection?.vertexIndex !== undefined) { event.preventDefault(); deleteVertex(); return }
      if (event.key === 'Delete' && selectedApartment && selection?.edgeIndex === undefined) { event.preventDefault(); deleteApartment(selectedApartment.id) }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [cancelDrawing, closeDrawing, deleteApartment, deleteVertex, isDrawing, notify, redo, roomCheckTargetId, roomGroupMenu, selectedApartment, selection?.vertexIndex, undo])

  useEffect(() => {
    if (roomGroupMenu && (isDrawing || roomCheckTargetId || groupableVisibleRooms.length < 2)) setRoomGroupMenu(null)
  }, [groupableVisibleRooms.length, isDrawing, roomCheckTargetId, roomGroupMenu])

  const runDetection = useCallback((source = image, startsNewProject = false) => {
    if (!source) return notify('Сначала загрузите изображение')
    if (serverParsing) return notify('Дождитесь серверного распознавания')
    const hasManualMarkup = apartments.some(apartment => apartment.polygons.length && !apartment.id.startsWith('apartment-detected-'))
    if (!startsNewProject && hasManualMarkup && !window.confirm('Заменить текущую ручную разметку автоматически найденными квартирами?')) return
    setDetecting(true)
    recordTestEvent('detection-started', { engine: analysisEngine, openCv: useOpenCv, neural: useNeural, svg: Boolean(source && source === image && imageInfo?.fileName.toLowerCase().endsWith('.svg')) })
    window.setTimeout(() => {
      void (async () => {
        try {
          let detected: Apartment[]
          let engineLabel = 'обычный анализ'
          let engineWarning: string | undefined
          const rasterFile = source === image ? rasterFileRef.current : null
          if (shouldUseServerForRaster(analysisEngine, Boolean(rasterFile)) && rasterFile) {
            const requestId = serverParseRequestRef.current + 1
            serverParseRequestRef.current = requestId
            setServerParsing(true)
            recordTestEvent('server-parse-started', { fileName: rasterFile.name })
            const floorPlan = await parseFloorplan(rasterFile)
            if (serverParseRequestRef.current !== requestId) return
            detected = floorPlanRoomsToApartments(floorPlan)
            engineLabel = `сервер · ${String(floorPlan.metadata?.model ?? 'Raster2Seq')}`
            recordTestEvent('server-parse-completed', {
              rooms: floorPlan.rooms.length,
              polygons: detected.length,
              model: floorPlan.metadata?.model,
            }, detected)
          } else {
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
              throw new Error(`CubiCasa не смогла определить квартиры: ${engineWarning}`)
            }
            } else if (useOpenCv) {
            const preparedFrame = await preprocessWithOpenCv(source)
            setOpenCvStatus('ready')
            detected = detectApartments(source, preparedFrame)
            engineLabel = 'OpenCV'
            } else detected = detectApartments(source)
          }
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
          setIsDrawing(false)
          notify(`Найдено квартир: ${detected.length} · ${engineLabel}${referenceEvaluation ? ` · эталон ${Math.round(referenceEvaluation.score * 100)}%` : ''}`)
        } catch (error) {
          if (useOpenCv) setOpenCvStatus('error')
          if (useNeural) setNeuralStatus('error')
          recordTestEvent('detection-error', { message: error instanceof Error ? error.message : String(error) })
          if (analysisEngine === 'server' && rasterFileRef.current) recordTestEvent('server-parse-error', { message: error instanceof Error ? error.message : String(error) })
          notify(error instanceof Error ? error.message : 'Не удалось определить квартиры')
        } finally {
          setDetecting(false)
          setServerParsing(false)
        }
      })()
    }, 30)
  }, [analysisEngine, apartments, commit, image, imageInfo?.fileName, notify, recordTestEvent, serverParsing, testSession?.reference?.project, useNeural, useOpenCv])

  const resetDetection = useCallback(() => {
    if (drawing.length) return notify('Сначала завершите текущий контур')
    const remaining = apartments.filter(apartment => !apartment.id.startsWith('apartment-detected-'))
    if (remaining.length === apartments.length) return
    commit(remaining, 'detection-reset', { removed: apartments.length - remaining.length })
    setSelection(null)
    setRoomCheckTargetId(null)
    setIsDrawing(false)
    notify('Автоматическое определение сброшено')
  }, [apartments, commit, drawing.length, notify])

  const selectAnalysisEngine = async (engine: AnalysisEngine) => {
    setAnalysisEngine(engine)
    setNeuralDetails('')
    if (engine !== 'neural') setNeuralStatus('idle')
    if (engine !== 'opencv') setOpenCvStatus('idle')

    if (engine === 'server') {
      notify('Выбран Raster2Seq через локальный API')
      return
    }
    if (engine === 'classic') {
      notify('Выбран обычный анализ без нейросети')
      return
    }
    if (engine === 'opencv') {
      setOpenCvStatus('loading')
      try {
        await loadOpenCv()
        setOpenCvStatus('ready')
        notify('OpenCV готов. Нажмите «Определить квартиры»')
      } catch {
        setAnalysisEngine('classic')
        setOpenCvStatus('error')
        notify('Не удалось запустить OpenCV. Выбран обычный анализ')
      }
      return
    }

    setNeuralStatus('loading')
    try {
      await loadNeuralModel()
      setNeuralStatus('ready')
      notify('CubiCasa ONNX готова. Нажмите «Определить квартиры»')
    } catch (error) {
      setAnalysisEngine('classic')
      setNeuralStatus('error')
      setNeuralDetails(error instanceof Error ? error.message : String(error))
      console.error('Не удалось загрузить локальную модель', error)
      notify(`Ошибка модели: ${error instanceof Error ? error.message : String(error)}. Выбран обычный анализ`)
    }
  }

  const loadImageFile = async (file?: File) => {
    if (!file) return
    if (serverParsing) return notify('Дождитесь серверного распознавания')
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
      const startsNewProject = !matchesImportedProject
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
        setIsDrawing(false)
        setBlendMode('multiply')
        setDefaultOpacity(1)
      }
      setImage(loaded)
      setImageInfo(info)
      rasterFileRef.current = isRasterPlanFile(file) ? file : null
      setExpectedProjectImage(null)
      setDirty(false)
      recordTestEvent('image-loaded', { fileName: file.name, width: info.width, height: info.height, sha256: fileHash }, startsNewProject ? [] : apartments, info, fileHash)
      window.setTimeout(() => fitToScreen(info), 0)
      notify('Изображение загружено')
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
    setIsDrawing(true)
  }

  const addPolygon = (apartment: Apartment) => {
    if (drawing.length) return notify('Сначала завершите текущий контур')
    setSelection({ apartmentId: apartment.id, polygonIndex: apartment.polygons.length })
    setDrawing([])
    setIsDrawing(true)
  }

  const updateApartment = (id: string, patch: Partial<Apartment>) => {
    commit(apartments.map(apartment => apartment.id === id ? { ...apartment, ...patch } : apartment), 'apartment-updated', { apartmentId: id, fields: Object.keys(patch) })
  }

  const openRoomGroupMenu = (event: React.MouseEvent<HTMLElement>) => {
    if (!image) return
    event.preventDefault()
    if (isDrawing || roomCheckTargetId || groupableVisibleRooms.length < 2) {
      setRoomGroupMenu(null)
      return
    }
    setRoomGroupMenu({ x: event.clientX, y: event.clientY, count: groupableVisibleRooms.length })
  }

  const groupVisibleRooms = () => {
    setRoomGroupMenu(null)
    const result = groupVisibleRoomsIntoApartment(apartments, defaultOpacity)
    if (!result.ok) return notify(result.reason === 'not-enough-rooms' ? 'Нужно показать минимум две комнаты' : 'Не удалось объединить контуры комнат')
    commit(result.apartments, 'rooms-grouped', { apartmentId: result.apartment.id, rooms: result.rooms.length })
    setSelection({ apartmentId: result.apartment.id, polygonIndex: 0 })
    notify(`Комнаты объединены в «${result.apartment.name}»`)
  }

  const ungroupApartment = (apartment: Apartment) => {
    const result = ungroupApartmentInList(apartments, apartment.id)
    if (!result) return
    commit(result.apartments, 'rooms-ungrouped', { apartmentId: apartment.id, rooms: result.rooms.length })
    setSelection(null)
    notify('Группировка снята')
  }

  const toggleRoomCheck = (apartment: Apartment) => {
    if (roomCheckTargetId === apartment.id) {
      setRoomCheckTargetId(null)
      notify('Проверка помещений завершена')
      return
    }
    setRoomCheckTargetId(apartment.id)
    setIsDrawing(false)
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

  const handlePlanPolygonClick = (apartment: Apartment, polygonIndex: number) => {
    const selected = selection?.apartmentId === apartment.id && selection.polygonIndex === polygonIndex
    if (!apartment.visible) {
      updateApartment(apartment.id, { visible: true })
      setSelection({ apartmentId: apartment.id, polygonIndex })
      return
    }
    if (!selected) {
      setSelection({ apartmentId: apartment.id, polygonIndex })
      return
    }
    updateApartment(apartment.id, { visible: false })
    setSelection(null)
  }

  const onStagePointerDown = (event: Konva.KonvaEventObject<PointerEvent>) => {
    if (!image) return
    if (roomGroupMenu) setRoomGroupMenu(null)
    const stage = event.target.getStage()!
    if (!isDrawing) {
      const pointer = stage.getPointerPosition()
      if (pointer) {
        panStartRef.current = { pointer, view }
        ignoreNextPlanClickRef.current = false
      }
    }
  }

  const onCanvasPointerDown = (event: React.PointerEvent<HTMLElement>) => {
    if (!image || !isDrawing || !selection || event.button !== 0) return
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
    if (!isDrawing && panStartRef.current && pointer) {
      const { pointer: start, view: initial } = panStartRef.current
      if (Math.hypot(pointer.x - start.x, pointer.y - start.y) > PAN_CLICK_SUPPRESSION_DISTANCE) ignoreNextPlanClickRef.current = true
      setView({ ...initial, x: initial.x + pointer.x - start.x, y: initial.y + pointer.y - start.y })
    }
  }

  const onStagePointerUp = () => {
    const shouldResetClickSuppression = ignoreNextPlanClickRef.current
    panStartRef.current = null
    if (shouldResetClickSuppression) window.setTimeout(() => { ignoreNextPlanClickRef.current = false }, 0)
  }

  const onStagePointerLeave = () => {
    panStartRef.current = null
    ignoreNextPlanClickRef.current = false
    setCursor(null)
    setCollapsePreview(null)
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

  const onDoubleClick = () => { if (isDrawing) closeDrawing() }

  const startDragHistory = () => {
    setCollapsePreview(null)
    ignoreNextPlanClickRef.current = true
    dragSnapshotRef.current = cloneApartments(apartments)
  }
  const finishDragHistory = (next: Apartment[], details: Record<string, unknown>) => {
    const dragSnapshot = dragSnapshotRef.current
    if (dragSnapshot) setUndoStack(stack => [...stack.slice(-79), dragSnapshot])
    dragSnapshotRef.current = null
    setRedoStack([])
    setApartments(next)
    setDirty(true)
    recordTestEvent('geometry-moved', details, next)
  }

  const moveVertex = (apartmentId: string, polygonIndex: number, vertexIndex: number, point: Point, finished = false, shiftKey = false) => {
    const source = { apartmentId, polygonIndex, vertexIndex }
    const editableApartments = apartments.filter(apartment => !hasNestedRooms(apartment))
    const coincidentVertices = collectCoincidentVertices(editableApartments, source)
    const vertexIndexState = buildVertexIndex(editableApartments)
    const movedPoint = shiftKey ? snapPointToAxes(vertexIndexState, source, point, undefined, coincidentVertices).point : point
    const target = findCollapseTarget(vertexIndexState, source, movedPoint, undefined, coincidentVertices)
    const collapseTarget = target && canCollapseVertex(editableApartments, source, target) ? target : null

    if (!finished) {
      setCollapsePreview(collapseTarget ? { target: collapseTarget } : null)
      setApartments(moveCoincidentVerticesToPoint(apartments, source, movedPoint))
      return movedPoint
    }

    setCollapsePreview(null)
    if (collapseTarget) {
      const result = collapseVertex(apartments, source, collapseTarget)
      finishDragHistory(result.apartments, {
        kind: 'vertex-collapse',
        apartmentId,
        polygonIndex,
        vertexIndex,
        point: collapseTarget.point,
        target: collapseTarget,
        sourceRemoved: result.sourceRemoved,
      })
      setSelection({ ...result.selectedVertex })
      return collapseTarget.point
    }

    const next = moveCoincidentVerticesToPoint(apartments, source, movedPoint)
    finishDragHistory(next, { kind: 'vertex', apartmentId, polygonIndex, vertexIndex, point: movedPoint })
    return movedPoint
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

  const startEdgeDrag = (apartmentId: string, polygonIndex: number, edgeIndex: number) => {
    setSelection({ apartmentId, polygonIndex, edgeIndex })
    edgeDragOffsetRef.current = { x: 0, y: 0 }
    startDragHistory()
  }

  const moveEdge = (apartmentId: string, polygonIndex: number, edgeIndex: number, dx: number, dy: number, finished = false) => {
    const snapshot = dragSnapshotRef.current
    if (!snapshot) return
    const offset = {
      x: edgeDragOffsetRef.current.x + dx,
      y: edgeDragOffsetRef.current.y + dy,
    }
    edgeDragOffsetRef.current = offset
    const next = moveEdgeByDelta(snapshot, { apartmentId, polygonIndex, edgeIndex }, offset)
    if (finished) {
      finishDragHistory(next, { kind: 'edge', apartmentId, polygonIndex, edgeIndex, dx: offset.x, dy: offset.y })
      edgeDragOffsetRef.current = { x: 0, y: 0 }
    } else setApartments(next)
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
          <button className="primary" onClick={() => imageInputRef.current?.click()} disabled={serverParsing}>Открыть план</button>
          <input ref={imageInputRef} type="file" accept=".jpg,.jpeg,.png,.svg,image/jpeg,image/png,image/svg+xml" hidden onChange={e => { void loadImageFile(e.target.files?.[0]); e.target.value = '' }} />
          <button className="detect-button" onClick={() => runDetection()} disabled={!image || detecting || serverParsing}>{detecting ? 'Анализ…' : 'Определить квартиры'}</button>
          <button className="reset-detection-button" onClick={resetDetection} disabled={detecting || serverParsing || !apartments.some(apartment => apartment.id.startsWith('apartment-detected-'))}>Сбросить определение</button>
          <button onClick={() => fitToScreen()} disabled={!image}>Вписать</button>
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
          className={`canvas-wrap ${isDrawing ? 'drawing' : ''}`}
          ref={canvasWrapRef}
          onPointerDownCapture={onCanvasPointerDown}
          onContextMenu={openRoomGroupMenu}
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
              <div className="local-note"><span>✓</span> PNG и JPEG отправляются на локальный сервер распознавания; JSON хранится в браузере</div>
            </div>
          )}
          {image && (
            <Stage
              width={size.width}
              height={size.height}
              onPointerDown={onStagePointerDown}
              onPointerMove={onStagePointerMove}
              onPointerUp={onStagePointerUp}
              onPointerLeave={onStagePointerLeave}
              onWheel={onWheel}
            >
              <Layer>
                <Group x={view.x} y={view.y} scaleX={view.scale} scaleY={view.scale}>
                  <Rect width={image.naturalWidth} height={image.naturalHeight} fill="#fff" shadowColor="#000" shadowBlur={20 / view.scale} shadowOpacity={0.25} />
                  <KonvaImage image={image} width={image.naturalWidth} height={image.naturalHeight} opacity={sourceOpacity} listening={false} />
                  {apartments.map(apartment => {
                    const grouped = hasNestedRooms(apartment)
                    const highlighted = hoveredId === apartment.id
                    const roomCheckTarget = roomCheckTargetId === apartment.id
                    const roomCheckCandidate = Boolean(roomCheckTargetId) && !roomCheckTarget
                    const fillOpacity = roomCheckCandidate ? Math.min(0.2, apartment.opacity) : apartment.visible ? (highlighted ? Math.min(0.75, apartment.opacity + 0.2) : apartment.opacity) : 0.24
                    const showFill = fillsVisible && (apartment.visible || highlighted || Boolean(roomCheckTargetId))
                    return (
                      <Group key={apartment.id}>
                        {showFill && (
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
                        )}
                        {apartment.polygons.map((polygon, polygonIndex) => {
                          const selected = selection?.apartmentId === apartment.id && selection?.polygonIndex === polygonIndex
                          return (
                          <Group key={polygonIndex}>
                        <Line
                          points={flattenPoints(polygon)} closed fill="rgba(0,0,0,0.001)"
                          stroke={selected || highlighted || roomCheckTarget ? '#ffffff' : 'rgba(0,0,0,0)'} strokeWidth={(selected || roomCheckTarget ? 3 : 1.25) / view.scale}
                          lineJoin="round"
                          draggable={!grouped && !roomCheckTargetId && !isDrawing && apartment.visible}
                          onPointerDown={event => {
                            if (!roomCheckTargetId && !isDrawing && apartment.visible) event.cancelBubble = true
                          }}
                          onMouseEnter={() => setHoveredId(apartment.id)}
                          onMouseLeave={() => setHoveredId(current => current === apartment.id ? null : current)}
                          onClick={event => {
                            event.cancelBubble = true
                            if (ignoreNextPlanClickRef.current) {
                              ignoreNextPlanClickRef.current = false
                              return
                            }
                            if (grouped && roomCheckTargetId) return
                            if (assignRoomByClick(apartment.id, polygonIndex) || isDrawing) return
                            handlePlanPolygonClick(apartment, polygonIndex)
                          }}
                          onDragStart={event => {
                            event.cancelBubble = true
                            setSelection({ apartmentId: apartment.id, polygonIndex })
                            startDragHistory()
                          }}
                          onDragEnd={event => { const node = event.target; movePolygon(apartment.id, polygonIndex, node.x(), node.y()); node.position({ x: 0, y: 0 }) }}
                        />
                        {!grouped && !isDrawing && selected && polygon.map((point, vertexIndex) => {
                          const next = polygon[(vertexIndex + 1) % polygon.length]
                          const edgeSelected = selection?.edgeIndex === vertexIndex
                          return (
                            <Group key={vertexIndex}>
                              <Line
                                points={[point.x, point.y, next.x, next.y]}
                                stroke={edgeSelected ? '#ffcb66' : 'rgba(255,255,255,0.01)'}
                                strokeWidth={(edgeSelected ? 4 : 1) / view.scale}
                                hitStrokeWidth={16 / view.scale}
                                draggable
                                onPointerDown={event => {
                                  event.cancelBubble = true
                                  setSelection({ apartmentId: apartment.id, polygonIndex, edgeIndex: vertexIndex })
                                }}
                                onClick={event => {
                                  event.cancelBubble = true
                                  setSelection({ apartmentId: apartment.id, polygonIndex, edgeIndex: vertexIndex })
                                }}
                                onDblClick={event => {
                                  event.cancelBubble = true
                                  const stage = event.target.getStage()!
                                  const p = pointFromStage(stage)
                                  if (p) insertVertex(apartment.id, polygonIndex, vertexIndex, p)
                                }}
                                onMouseEnter={event => { event.target.getStage()!.container().style.cursor = 'move' }}
                                onMouseLeave={event => { event.target.getStage()!.container().style.cursor = 'default' }}
                                onDragStart={event => {
                                  event.cancelBubble = true
                                  startEdgeDrag(apartment.id, polygonIndex, vertexIndex)
                                }}
                                onDragMove={event => {
                                  const node = event.target
                                  moveEdge(apartment.id, polygonIndex, vertexIndex, node.x(), node.y())
                                  node.position({ x: 0, y: 0 })
                                }}
                                onDragEnd={event => {
                                  const node = event.target
                                  moveEdge(apartment.id, polygonIndex, vertexIndex, node.x(), node.y(), true)
                                  node.position({ x: 0, y: 0 })
                                }}
                              />
                              <Circle x={point.x} y={point.y} radius={5.5 / view.scale} fill={selection?.vertexIndex === vertexIndex ? '#ffcb66' : '#fff'} stroke={apartment.color} strokeWidth={2 / view.scale}
                                draggable onPointerDown={event => { event.cancelBubble = true; setSelection({ apartmentId: apartment.id, polygonIndex, vertexIndex }) }}
                                onDragStart={startDragHistory}
                                onDragMove={event => {
                                  const point = moveVertex(apartment.id, polygonIndex, vertexIndex, { x: event.target.x(), y: event.target.y() }, false, event.evt.shiftKey)
                                  event.target.position(point)
                                }}
                                onDragEnd={event => {
                                  const point = moveVertex(apartment.id, polygonIndex, vertexIndex, { x: event.target.x(), y: event.target.y() }, true, event.evt.shiftKey)
                                  event.target.position(point)
                                }}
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
                  {isDrawing && drawnPreview.length > 0 && (
                    <>
                      <Line points={flattenPoints(drawnPreview)} stroke={selectedApartment?.color ?? '#4C8DFF'} strokeWidth={2.5 / view.scale} dash={[8 / view.scale, 5 / view.scale]} lineJoin="round" />
                      {drawing.map((point, index) => <Circle key={index} x={point.x} y={point.y} radius={(index === 0 ? 7 : 5) / view.scale} fill={index === 0 ? '#ffcb66' : '#fff'} stroke={selectedApartment?.color ?? '#4C8DFF'} strokeWidth={2 / view.scale} listening={false} />)}
                    </>
                  )}
                  {collapsePreview && (
                    <Circle
                      x={collapsePreview.target.point.x}
                      y={collapsePreview.target.point.y}
                      radius={11 / view.scale}
                      fill="rgba(255, 203, 102, 0.18)"
                      stroke="#ffcb66"
                      strokeWidth={3 / view.scale}
                      listening={false}
                    />
                  )}
                </Group>
              </Layer>
            </Stage>
          )}
          {image && isDrawing && <div className="mode-hint">Клик — точка · Enter / двойной клик — замкнуть · Esc — отменить</div>}
          {image && !isDrawing && selection?.edgeIndex !== undefined && <div className="mode-hint">Перетащите выбранную сторону · двойной клик — добавить вершину</div>}
          {image && roomCheckTargetId && <div className="mode-hint room-check-hint">Клик по голубому помещению — добавить · клик по белому контуру — исключить · Esc — завершить</div>}
          {image && roomGroupMenu && (
            <div
              className="context-menu"
              role="menu"
              style={{ left: roomGroupMenu.x, top: roomGroupMenu.y }}
              onPointerDown={event => event.stopPropagation()}
              onContextMenu={event => event.preventDefault()}
            >
              <button role="menuitem" onClick={groupVisibleRooms}>Объединить комнаты ({roomGroupMenu.count}) в квартиру</button>
            </div>
          )}
          {image && serverParsing && (
            <div className="parse-overlay" role="status" aria-live="polite">
              <div className="parse-spinner" />
              <strong>Распознаём план…</strong>
            </div>
          )}
        </section>

        <aside className="sidebar">
          <div className="sidebar-header"><div><h2>Квартиры</h2><span>{apartments.length}</span></div><button className="icon-primary" onClick={createNewApartment} title="Новая квартира">＋</button></div>
          <div className="apartment-list">
            {!apartments.length && <div className="list-empty">Создайте квартиру и обведите её контур на плане</div>}
            {apartments.map((apartment, index) => {
              const selected = selection?.apartmentId === apartment.id
              const grouped = hasNestedRooms(apartment)
              const roomCount = apartment.rooms?.length ?? 0
              return (
                <div key={apartment.id} className="apartment-entry">
                  <div className={`apartment-card ${selected ? 'selected' : ''} ${grouped ? 'grouped' : ''}`} onMouseEnter={() => setHoveredId(apartment.id)} onMouseLeave={() => setHoveredId(null)} onClick={() => { if (!apartment.visible) updateApartment(apartment.id, { visible: true }); setSelection({ apartmentId: apartment.id, polygonIndex: Math.max(0, apartment.polygons.length - 1) }) }}>
                    <button className="visibility" title={apartment.visible ? 'Скрыть' : 'Показать'} onClick={event => { event.stopPropagation(); updateApartment(apartment.id, { visible: !apartment.visible }) }}>{apartment.visible ? '●' : '○'}</button>
                    <span className="color-dot" style={{ background: apartment.color }} />
                    <div className="card-copy"><strong>{apartment.name}</strong><small>{grouped ? `${roomCount} комнат · контур квартиры` : `${apartment.polygons.length} ${apartment.polygons.length === 1 ? 'полигон' : 'полигонов'}`}</small></div>
                    <div className="card-actions">
                      <button title="Выше" disabled={index === 0} onClick={e => { e.stopPropagation(); reorder(apartment.id, -1) }}>↑</button>
                      <button title="Ниже" disabled={index === apartments.length - 1} onClick={e => { e.stopPropagation(); reorder(apartment.id, 1) }}>↓</button>
                    </div>
                  </div>
                  {grouped && (
                    <div className="room-list">
                      {apartment.rooms!.map(room => (
                        <div key={room.id} className="room-item">
                          <span className="color-dot" style={{ background: room.color }} />
                          <div className="card-copy"><strong>{room.name}</strong><small>{room.polygons.length} {room.polygons.length === 1 ? 'полигон' : 'полигонов'}</small></div>
                        </div>
                      ))}
                    </div>
                  )}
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
              {hasNestedRooms(selectedApartment) ? (
                <button className="wide" onClick={() => ungroupApartment(selectedApartment)}>Снять группировку</button>
              ) : (
                <>
                  <button className="wide" onClick={() => addPolygon(selectedApartment)}>＋ Добавить полигон</button>
                  <button className={`wide room-check-button ${roomCheckTargetId === selectedApartment.id ? 'active' : ''}`} onClick={() => toggleRoomCheck(selectedApartment)}>
                    {roomCheckTargetId === selectedApartment.id ? '✓ Проверка помещений включена' : 'Проверять помещения этой квартиры'}
                  </button>
                  {roomCheckTargetId === selectedApartment.id && <p className="editing-tip">Другие найденные помещения показаны бледно. Клик добавляет их в эту квартиру; повторный клик по её помещению переносит его в «Не назначено».</p>}
                  <p className="editing-tip">Клик по стороне выбирает её, перетаскивание двигает сторону. Двойной клик по стороне добавляет вершину, по вершине — удаляет.</p>
                </>
              )}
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
              <label className="engine-picker">
                <span>Движок для JPG/PNG</span>
                <select value={analysisEngine} disabled={detecting || serverParsing || neuralStatus === 'loading' || openCvStatus === 'loading'} onChange={event => void selectAnalysisEngine(event.target.value as AnalysisEngine)}>
                  <option value="server">Raster2Seq · локальный API · исследовательский</option>
                  <option value="neural">CubiCasa ONNX · браузер · исследовательский</option>
                  <option value="opencv">OpenCV · браузер</option>
                  <option value="classic">Обычный анализ · браузер</option>
                </select>
              </label>
              <div className={`engine-status ${analysisEngine === 'neural' ? neuralStatus : analysisEngine === 'opencv' ? openCvStatus : 'ready'}`}>
                {analysisEngine === 'server' && 'Активен Raster2Seq cubicasa5k · запрос только на 127.0.0.1'}
                {analysisEngine === 'neural' && (neuralStatus === 'loading' ? 'Загрузка CubiCasa ONNX…' : neuralStatus === 'ready' ? 'CubiCasa ONNX готова · модель 93 МБ' : neuralStatus === 'error' ? 'Ошибка CubiCasa ONNX' : 'CubiCasa ONNX выбрана')}
                {analysisEngine === 'opencv' && (openCvStatus === 'loading' ? 'Загрузка OpenCV…' : openCvStatus === 'ready' ? 'OpenCV готов' : openCvStatus === 'error' ? 'Ошибка OpenCV' : 'OpenCV выбран')}
                {analysisEngine === 'classic' && 'Активен обычный анализ без нейросети'}
              </div>
              <small className="engine-detail">Каждый запуск заменяет результат и использует только выбранный движок</small>
              {analysisEngine === 'neural' && neuralDetails && <small className="engine-detail">{neuralDetails}</small>}
              <small className="engine-detail">Для SVG всегда используется анализ структуры самого SVG.</small>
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
        <span>{Math.round(view.scale * 100)}%</span><span className="separator" /><span>X: {cursor ? Math.round(cursor.x) : '—'} · Y: {cursor ? Math.round(cursor.y) : '—'}</span><span className="status-spacer" /><span>{imageInfo ? `${imageInfo.width} × ${imageInfo.height} px · ${imageInfo.fileName}` : 'Нет изображения'}</span><span className="local-pill">{serverParsing ? 'Сервер' : 'Готово'}</span>
      </footer>
      {toast && <div className="toast" role="status">{toast}</div>}
    </div>
  )
}
