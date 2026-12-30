// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook, act, cleanup } from '@testing-library/react'

// Upload server calls, held open until the test resolves them.
const createUpload = vi.fn()
const saveVideo = vi.fn()
vi.mock('#/server/admin/returned-parcel-videos', () => ({
  createReturnedParcelVideoUpload: (...a: unknown[]) => createUpload(...a),
  saveReturnedParcelVideo: (...a: unknown[]) => saveVideo(...a),
}))
vi.mock('#/lib/supabase/client', () => ({
  getSupabaseBrowserClient: () => ({
    storage: {
      from: () => ({
        uploadToSignedUrl: () => Promise.resolve({ error: null }),
      }),
    },
  }),
}))

class FakeRecorder {
  static isTypeSupported = () => true
  state: 'inactive' | 'recording' = 'inactive'
  ondataavailable: ((e: { data: Blob }) => void) | null = null
  onstop: (() => void) | null = null
  start() {
    this.state = 'recording'
  }
  stop() {
    this.state = 'inactive'
    this.ondataavailable?.({ data: new Blob(['frame']) })
    queueMicrotask(() => this.onstop?.())
  }
}

const { useUnboxingRecorder } = await import('./UnboxingRecorder')

function target(n: string) {
  return {
    key: `rts:${n}`,
    orderId: n,
    kind: 'rts' as const,
    orderNumber: `SP-${n}`,
    trackingNumber: `JT${n}`,
  }
}

beforeEach(() => {
  vi.stubGlobal('MediaRecorder', FakeRecorder)
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: {
      getUserMedia: () =>
        Promise.resolve({ getTracks: () => [{ stop: () => {} }] }),
    },
  })
  HTMLMediaElement.prototype.play = () => Promise.resolve()
  HTMLCanvasElement.prototype.getContext = (() => ({
    canvas: { width: 1280, height: 720 },
    fillRect: () => {},
    drawImage: () => {},
    fillText: () => {},
    beginPath: () => {},
    arc: () => {},
    fill: () => {},
  })) as never
  HTMLCanvasElement.prototype.captureStream = (() => ({})) as never
  createUpload.mockReset()
  saveVideo.mockReset()
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('useUnboxingRecorder', () => {
  it('keeps recording the next parcel while the previous video uploads', async () => {
    let finishUpload: (v: unknown) => void = () => {}
    createUpload.mockReturnValue(
      new Promise((resolve) => {
        finishUpload = resolve
      }),
    )
    saveVideo.mockResolvedValue({
      id: 'v1',
      durationSeconds: 3,
      createdAt: '2026-12-30T09:00:00Z',
      recordedByName: 'Bry',
      deleted: false,
    })
    const onSaved = vi.fn()
    const canvasRef = { current: document.createElement('canvas') }
    const { result } = renderHook(() =>
      useUnboxingRecorder({ canvasRef, onSaved }),
    )

    await act(() => result.current.start(target('1')))
    expect(result.current.status).toBe('recording')

    // Scan the next parcel: the first video starts uploading.
    await act(() => result.current.start(target('2')))
    expect(result.current.status).toBe('recording')
    expect(result.current.target?.key).toBe('rts:2')
    expect(result.current.uploads).toMatchObject([
      { orderNumber: 'SP-1', status: 'uploading' },
    ])

    // The first upload finishing must not touch the second recording.
    await act(async () => {
      finishUpload({ path: '1/rts-x.webm', token: 't' })
      await new Promise((r) => setTimeout(r, 0))
    })
    expect(onSaved).toHaveBeenCalledWith('rts:1', expect.anything())
    expect(result.current.uploads).toMatchObject([
      { orderNumber: 'SP-1', status: 'saved' },
    ])
    expect(result.current.status).toBe('recording')
    expect(result.current.target?.key).toBe('rts:2')
  })
})
