import { describe, expect, it } from 'vitest'
import { appendTestEvent, createTestSession, latestProjectFromSession, setTestReference, validateTestSession } from './testSession'
import type { ProjectFile } from './types'

const project: ProjectFile = {
  version: 1,
  image: { fileName: 'plan.svg', width: 100, height: 80 },
  settings: { defaultOpacity: 1, blendMode: 'multiply' },
  apartments: [],
}

describe('test sessions', () => {
  it('stores versioned events and retrieves the latest snapshot', () => {
    const session = appendTestEvent(createTestSession(), 'detection-completed', { count: 0 }, project)
    expect(latestProjectFromSession(session)).toEqual(project)
    expect(validateTestSession(JSON.parse(JSON.stringify(session)))).toEqual(session)
  })

  it('rejects malformed sessions', () => {
    expect(() => validateTestSession({ version: 2, events: [] })).toThrow('Некорректный файл')
  })

  it('keeps a validated reference project', () => {
    const session = setTestReference(createTestSession(), project)
    expect(validateTestSession(session).reference?.project).toEqual(project)
    expect(session.events.at(-1)?.type).toBe('reference-saved')
  })
})
