import { afterEach, describe, expect, it, vi } from 'vitest'
import { floorPlanRoomsToApartments, floorplanParseEndpoint, parseFloorplan } from './floorplanApi'

describe('floorplan backend api', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })

  it('maps valid room polygons to editable apartments', () => {
    const apartments = floorPlanRoomsToApartments({
      rooms: [
        { id: 'r1', type: 'living_room', polygon: [{ x: 1, y: 2 }, { x: 5, y: 2 }, { x: 5, y: 7 }] },
        { id: 'bad', type: 'hall', polygon: [{ x: 0, y: 0 }, { x: 1, y: 1 }] },
        { id: 'r2', polygon: [{ x: 10, y: 10 }, { x: 15, y: 10 }, { x: 15, y: 20 }] },
      ],
    })

    expect(apartments).toEqual([
      {
        id: 'apartment-detected-server-r1',
        name: 'living_room',
        color: '#A0DFFE',
        opacity: 1,
        visible: false,
        polygons: [[{ x: 1, y: 2 }, { x: 5, y: 2 }, { x: 5, y: 7 }]],
      },
      {
        id: 'apartment-detected-server-r2',
        name: 'Комната 2',
        color: '#A0DFFE',
        opacity: 1,
        visible: false,
        polygons: [[{ x: 10, y: 10 }, { x: 15, y: 10 }, { x: 15, y: 20 }]],
      },
    ])
  })

  it('builds parse endpoint from Vite env', () => {
    vi.stubEnv('VITE_FLOORPLAN_API_URL', 'http://api.test/')
    expect(floorplanParseEndpoint()).toBe('http://api.test/api/v1/floorplans/parse')
  })

  it('passes FastAPI detail through failed requests', async () => {
    vi.stubEnv('VITE_FLOORPLAN_API_URL', 'http://api.test')
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ detail: 'Only PNG and JPEG images are supported.' }), { status: 415 })))

    await expect(parseFloorplan(new File(['bad'], 'plan.gif', { type: 'image/gif' }))).rejects.toThrow('Only PNG and JPEG images are supported.')
    expect(fetch).toHaveBeenCalledWith('http://api.test/api/v1/floorplans/parse', expect.objectContaining({ method: 'POST' }))
  })
})
