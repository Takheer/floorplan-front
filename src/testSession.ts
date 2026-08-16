import { validateProject } from './project'
import type { ImageInfo, ProjectFile } from './types'

export type TestImageInfo = ImageInfo & { sha256?: string }

export type TestSessionEvent = {
  id: string
  at: string
  type: string
  details?: Record<string, unknown>
  project?: ProjectFile
}

export type TestSession = {
  version: 1
  sessionId: string
  startedAt: string
  image?: TestImageInfo
  events: TestSessionEvent[]
  reference?: {
    createdAt: string
    project: ProjectFile
  }
}

const DB_NAME = 'floor-plan-test-mode'
const STORE_NAME = 'sessions'
const ACTIVE_KEY = 'active'

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

export function createTestSession(image?: TestImageInfo, project?: ProjectFile): TestSession {
  const now = new Date().toISOString()
  const session: TestSession = {
    version: 1,
    sessionId: crypto.randomUUID(),
    startedAt: now,
    image,
    events: [],
  }
  return project ? appendTestEvent(session, 'session-started', {}, project) : session
}

export function appendTestEvent(session: TestSession, type: string, details?: Record<string, unknown>, project?: ProjectFile): TestSession {
  return {
    ...session,
    events: [...session.events, { id: crypto.randomUUID(), at: new Date().toISOString(), type, details, project }],
  }
}

export function setTestReference(session: TestSession, project: ProjectFile): TestSession {
  const createdAt = new Date().toISOString()
  return appendTestEvent({ ...session, reference: { createdAt, project: structuredClone(project) } }, 'reference-saved', {
    apartmentCount: project.apartments.length,
  }, project)
}

export function validateTestSession(value: unknown): TestSession {
  if (!isObject(value) || value.version !== 1 || typeof value.sessionId !== 'string' || typeof value.startedAt !== 'string' || !Array.isArray(value.events)) {
    throw new Error('Некорректный файл тестовой сессии')
  }
  let image: TestImageInfo | undefined
  if (value.image !== undefined) {
    if (!isObject(value.image) || typeof value.image.fileName !== 'string' || !Number.isFinite(value.image.width) || !Number.isFinite(value.image.height)) {
      throw new Error('Некорректные сведения об изображении в тестовой сессии')
    }
    image = {
      fileName: value.image.fileName,
      width: Number(value.image.width),
      height: Number(value.image.height),
      ...(typeof value.image.sha256 === 'string' ? { sha256: value.image.sha256 } : {}),
    }
  }
  const events = value.events.map((event, index): TestSessionEvent => {
    if (!isObject(event) || typeof event.id !== 'string' || typeof event.at !== 'string' || typeof event.type !== 'string') {
      throw new Error(`Некорректное событие ${index + 1}`)
    }
    const details = isObject(event.details) ? event.details : undefined
    const project = event.project === undefined ? undefined : validateProject(event.project)
    return { id: event.id, at: event.at, type: event.type, details, project }
  })
  let reference: TestSession['reference']
  if (value.reference !== undefined) {
    if (!isObject(value.reference) || typeof value.reference.createdAt !== 'string') throw new Error('Некорректный эталон тестовой сессии')
    reference = { createdAt: value.reference.createdAt, project: validateProject(value.reference.project) }
  }
  return { version: 1, sessionId: value.sessionId, startedAt: value.startedAt, image, events, reference }
}

export function latestProjectFromSession(session: TestSession) {
  for (let index = session.events.length - 1; index >= 0; index -= 1) {
    if (session.events[index].project) return session.events[index].project
  }
  return undefined
}

export async function sha256File(file: File) {
  const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer())
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('')
}

function openDatabase() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1)
    request.onupgradeneeded = () => request.result.createObjectStore(STORE_NAME)
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

async function withStore<T>(mode: IDBTransactionMode, operation: (store: IDBObjectStore) => IDBRequest<T>) {
  const database = await openDatabase()
  return new Promise<T>((resolve, reject) => {
    const transaction = database.transaction(STORE_NAME, mode)
    const request = operation(transaction.objectStore(STORE_NAME))
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
    transaction.oncomplete = () => database.close()
  })
}

export const saveActiveTestSession = (session: TestSession) => withStore('readwrite', store => store.put(session, ACTIVE_KEY))
export const loadActiveTestSession = () => withStore<TestSession | undefined>('readonly', store => store.get(ACTIVE_KEY))
export const clearActiveTestSession = () => withStore('readwrite', store => store.delete(ACTIVE_KEY))
