import { useCallback, useEffect, useRef, useState } from 'react'
import type { RefObject } from 'react'
import { getSupabaseBrowserClient } from '#/lib/supabase/client'
import {
  RETURNED_PARCEL_VIDEO_BUCKET,
  RETURNED_PARCEL_VIDEO_MAX_SECONDS,
} from '#/lib/admin/returned-items'
import type {
  ReturnedParcelKind,
  ReturnedParcelVideo,
} from '#/lib/admin/returned-items'
import {
  createReturnedParcelVideoUpload,
  saveReturnedParcelVideo,
} from '#/server/admin/returned-parcel-videos'

/**
 * Unboxing video for a returned parcel (TikTok Shop wants one for return
 * claims). Records the packing PC's webcam through a canvas so the order
 * number, tracking number and the date/time are burned into every frame,
 * then uploads straight to Storage with a signed upload URL.
 */

export interface UnboxingTarget {
  key: string
  orderId: string
  kind: ReturnedParcelKind
  orderNumber: string
  trackingNumber: string | null
}

/** The recording itself; uploads are tracked separately so a finishing
 *  upload never changes the state of the next parcel's recording. */
export type UnboxingStatus = 'idle' | 'starting' | 'recording' | 'error'

export interface UnboxingUpload {
  id: number
  orderNumber: string
  status: 'uploading' | 'saved' | 'error'
  error: string | null
}

interface UploadJob {
  blob: Blob
  mime: 'video/webm' | 'video/mp4'
  target: UnboxingTarget
  startedAt: Date
  seconds: number
}

const FPS = 15
const BITRATE = 1_000_000
const WIDTH = 1280
const HEIGHT = 720

/** Per-PC switch: some packing PCs have no webcam. */
const SETTING_KEY = 'spades.returns.unboxingVideo'

export function useUnboxingVideoSetting(): [boolean, (on: boolean) => void] {
  const [on, setOn] = useState(true)
  useEffect(() => {
    setOn(window.localStorage.getItem(SETTING_KEY) !== 'off')
  }, [])
  const update = useCallback((value: boolean) => {
    setOn(value)
    window.localStorage.setItem(SETTING_KEY, value ? 'on' : 'off')
  }, [])
  return [on, update]
}

function pickMimeType(): {
  recorder: string
  file: 'video/webm' | 'video/mp4'
} {
  const options = [
    'video/webm;codecs=vp9',
    'video/webm;codecs=vp8',
    'video/webm',
    'video/mp4',
  ]
  for (const o of options) {
    if (MediaRecorder.isTypeSupported(o)) {
      return {
        recorder: o,
        file: o.startsWith('video/mp4') ? 'video/mp4' : 'video/webm',
      }
    }
  }
  return { recorder: '', file: 'video/webm' }
}

function cameraErrorMessage(err: unknown): string {
  const name = err instanceof DOMException ? err.name : ''
  if (name === 'NotAllowedError') {
    return 'Camera access is blocked. Allow the camera for this site in the browser, then press Record video.'
  }
  if (name === 'NotFoundError' || name === 'OverconstrainedError') {
    return 'No webcam found on this PC. Plug one in, or turn off "Record unboxing video" here.'
  }
  return 'Couldn’t open the webcam. Close other apps using it and try again.'
}

function stamp(date: Date): string {
  return date.toLocaleString('en-US', {
    timeZone: 'Asia/Manila',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    second: '2-digit',
  })
}

function drawFrame(
  ctx: CanvasRenderingContext2D,
  video: HTMLVideoElement,
  target: UnboxingTarget,
) {
  const { width, height } = ctx.canvas
  ctx.fillStyle = '#000'
  ctx.fillRect(0, 0, width, height)
  if (video.videoWidth > 0) {
    // Fit the camera image inside the frame.
    const scale = Math.min(width / video.videoWidth, height / video.videoHeight)
    const w = video.videoWidth * scale
    const h = video.videoHeight * scale
    ctx.drawImage(video, (width - w) / 2, (height - h) / 2, w, h)
  }
  const bar = Math.round(height * 0.085)
  ctx.fillStyle = 'rgba(0,0,0,0.65)'
  ctx.fillRect(0, height - bar, width, bar)
  ctx.fillStyle = '#fff'
  ctx.font = `600 ${Math.round(bar * 0.42)}px system-ui, sans-serif`
  ctx.textBaseline = 'middle'
  ctx.textAlign = 'left'
  const label = ['RETURN UNBOXING', target.orderNumber, target.trackingNumber]
    .filter(Boolean)
    .join('  ·  ')
  ctx.fillText(label, bar * 0.4, height - bar / 2)
  ctx.textAlign = 'right'
  ctx.fillText(stamp(new Date()), width - bar * 0.4, height - bar / 2)
  // Recording dot.
  ctx.fillStyle = '#ef4444'
  ctx.beginPath()
  ctx.arc(bar * 0.6, bar * 0.6, bar * 0.18, 0, Math.PI * 2)
  ctx.fill()
}

export function useUnboxingRecorder({
  canvasRef,
  onSaved,
}: {
  canvasRef: RefObject<HTMLCanvasElement | null>
  onSaved: (key: string, video: ReturnedParcelVideo) => void
}) {
  const [status, setStatus] = useState<UnboxingStatus>('idle')
  const [target, setTarget] = useState<UnboxingTarget | null>(null)
  const [elapsed, setElapsed] = useState(0)
  const [error, setError] = useState<string | null>(null)

  const streamRef = useRef<MediaStream | null>(null)
  const videoRef = useRef<HTMLVideoElement | null>(null)
  const recorderRef = useRef<MediaRecorder | null>(null)
  const chunksRef = useRef<Blob[]>([])
  const drawTimer = useRef<number | null>(null)
  const tickTimer = useRef<number | null>(null)
  const startedAt = useRef<Date | null>(null)
  const targetRef = useRef<UnboxingTarget | null>(null)
  const [uploads, setUploads] = useState<UnboxingUpload[]>([])
  const jobs = useRef(new Map<number, UploadJob>())
  const nextUploadId = useRef(1)
  const stopWaiters = useRef<(() => void)[]>([])
  const onSavedRef = useRef(onSaved)
  onSavedRef.current = onSaved

  const releaseCamera = useCallback(() => {
    if (drawTimer.current !== null) window.clearInterval(drawTimer.current)
    if (tickTimer.current !== null) window.clearInterval(tickTimer.current)
    drawTimer.current = null
    tickTimer.current = null
    streamRef.current?.getTracks().forEach((t) => t.stop())
    streamRef.current = null
    if (videoRef.current) videoRef.current.srcObject = null
  }, [])

  const setUpload = useCallback(
    (id: number, patch: Partial<UnboxingUpload>) =>
      setUploads((prev) =>
        prev.map((u) => (u.id === id ? { ...u, ...patch } : u)),
      ),
    [],
  )

  const upload = useCallback(
    async (id: number) => {
      const job = jobs.current.get(id)
      if (!job) return
      setUpload(id, { status: 'uploading', error: null })
      try {
        const { path, token } = await createReturnedParcelVideoUpload({
          data: {
            orderId: job.target.orderId,
            kind: job.target.kind,
            mimeType: job.mime,
          },
        })
        const { error: uploadError } = await getSupabaseBrowserClient()
          .storage.from(RETURNED_PARCEL_VIDEO_BUCKET)
          .uploadToSignedUrl(path, token, job.blob, { contentType: job.mime })
        if (uploadError) throw uploadError
        const video = await saveReturnedParcelVideo({
          data: {
            orderId: job.target.orderId,
            kind: job.target.kind,
            path,
            mimeType: job.mime,
            sizeBytes: job.blob.size,
            durationSeconds: job.seconds,
            startedAt: job.startedAt.toISOString(),
            trackingNumber: job.target.trackingNumber,
          },
        })
        jobs.current.delete(id)
        onSavedRef.current(job.target.key, video)
        setUpload(id, { status: 'saved' })
        // A saved line clears itself after a few seconds.
        window.setTimeout(
          () => setUploads((prev) => prev.filter((u) => u.id !== id)),
          6000,
        )
      } catch (err) {
        setUpload(id, {
          status: 'error',
          error: `Not saved: ${err instanceof Error ? err.message : String(err)}`,
        })
      }
    },
    [setUpload],
  )

  const queueUpload = useCallback(
    (job: UploadJob) => {
      const id = nextUploadId.current++
      jobs.current.set(id, job)
      setUploads((prev) => [
        ...prev,
        {
          id,
          orderNumber: job.target.orderNumber,
          status: 'uploading',
          error: null,
        },
      ])
      void upload(id)
    },
    [upload],
  )

  const dismissUpload = useCallback((id: number) => {
    jobs.current.delete(id)
    setUploads((prev) => prev.filter((u) => u.id !== id))
  }, [])

  /** Stops recording (if any) and uploads. Resolves once recording ended. */
  const stop = useCallback(async () => {
    const recorder = recorderRef.current
    if (!recorder || recorder.state === 'inactive') return
    await new Promise<void>((resolve) => {
      stopWaiters.current.push(resolve)
      recorder.stop()
    })
  }, [])

  const start = useCallback(
    async (next: UnboxingTarget) => {
      if (recorderRef.current && recorderRef.current.state !== 'inactive') {
        if (targetRef.current?.key === next.key) return
        await stop()
      }
      if (
        typeof MediaRecorder === 'undefined' ||
        !('mediaDevices' in navigator)
      ) {
        setTarget(next)
        setError(
          'This browser can’t record video. Use Chrome on the packing PC.',
        )
        setStatus('error')
        return
      }
      const canvas = canvasRef.current
      if (!canvas) return
      setTarget(next)
      targetRef.current = next
      setError(null)
      setElapsed(0)
      setStatus('starting')
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { width: { ideal: WIDTH }, height: { ideal: HEIGHT } },
          audio: false,
        })
        streamRef.current = stream
        const video = videoRef.current ?? document.createElement('video')
        videoRef.current = video
        video.muted = true
        video.playsInline = true
        video.srcObject = stream
        await video.play().catch(() => {})

        canvas.width = WIDTH
        canvas.height = HEIGHT
        const ctx = canvas.getContext('2d')
        if (!ctx) throw new Error('Canvas not available')
        drawFrame(ctx, video, next)
        drawTimer.current = window.setInterval(
          () => drawFrame(ctx, video, next),
          1000 / FPS,
        )

        const mime = pickMimeType()
        const recorder = new MediaRecorder(canvas.captureStream(FPS), {
          ...(mime.recorder ? { mimeType: mime.recorder } : {}),
          videoBitsPerSecond: BITRATE,
        })
        chunksRef.current = []
        recorder.ondataavailable = (e) => {
          if (e.data.size > 0) chunksRef.current.push(e.data)
        }
        recorder.onstop = () => {
          const began = startedAt.current ?? new Date()
          const seconds = Math.round((Date.now() - began.getTime()) / 1000)
          releaseCamera()
          const blob = new Blob(chunksRef.current, { type: mime.file })
          chunksRef.current = []
          recorderRef.current = null
          const waiters = stopWaiters.current
          stopWaiters.current = []
          waiters.forEach((w) => w())
          // Only this recording's state: a newer one may already be starting.
          if (targetRef.current?.key === next.key) {
            setStatus('idle')
          }
          if (blob.size === 0) return
          queueUpload({
            blob,
            mime: mime.file,
            target: next,
            startedAt: began,
            seconds,
          })
        }
        recorderRef.current = recorder
        startedAt.current = new Date()
        recorder.start(1000)
        setStatus('recording')
        tickTimer.current = window.setInterval(() => {
          const began = startedAt.current
          if (!began) return
          const secs = Math.floor((Date.now() - began.getTime()) / 1000)
          setElapsed(secs)
          if (secs >= RETURNED_PARCEL_VIDEO_MAX_SECONDS) void stop()
        }, 500)
      } catch (err) {
        releaseCamera()
        setError(cameraErrorMessage(err))
        setStatus('error')
      }
    },
    [canvasRef, releaseCamera, stop, queueUpload],
  )

  /** Drop the clip without saving (e.g. scanned the wrong parcel). */
  const discard = useCallback(() => {
    const recorder = recorderRef.current
    if (recorder && recorder.state !== 'inactive') {
      recorder.onstop = () => {
        releaseCamera()
        recorderRef.current = null
        const waiters = stopWaiters.current
        stopWaiters.current = []
        waiters.forEach((w) => w())
      }
      recorder.stop()
    } else {
      releaseCamera()
    }
    chunksRef.current = []
    setStatus('idle')
    setTarget(null)
    targetRef.current = null
    setError(null)
  }, [releaseCamera])

  /** Close a camera error. */
  const dismiss = useCallback(() => {
    setStatus((prev) => (prev === 'error' ? 'idle' : prev))
    setError(null)
  }, [])

  // Leaving the page: never keep the webcam on.
  useEffect(
    () => () => {
      const recorder = recorderRef.current
      if (recorder && recorder.state !== 'inactive') {
        recorder.onstop = null
        recorder.stop()
      }
      releaseCamera()
    },
    [releaseCamera],
  )

  return {
    status,
    target,
    elapsed,
    error,
    uploads,
    start,
    stop,
    discard,
    dismiss,
    retryUpload: upload,
    dismissUpload,
  }
}

export type UnboxingRecorder = ReturnType<typeof useUnboxingRecorder>

export function formatDuration(seconds: number): string {
  const m = Math.floor(seconds / 60)
  const s = seconds % 60
  return `${m}:${String(s).padStart(2, '0')}`
}

/** Floating panel: live preview while recording, plus each upload. */
export function UnboxingPanel({
  recorder,
  canvasRef,
}: {
  recorder: UnboxingRecorder
  canvasRef: RefObject<HTMLCanvasElement | null>
}) {
  const { status, target, elapsed, error, uploads } = recorder
  const live = status === 'starting' || status === 'recording'
  return (
    <div
      className={`fixed right-4 bottom-4 z-40 w-80 overflow-hidden rounded-xl border border-neutral-200 bg-white shadow-xl ${
        status === 'idle' && uploads.length === 0 ? 'hidden' : ''
      }`}
      role="region"
      aria-label="Unboxing video"
    >
      <canvas
        ref={canvasRef}
        className={`block aspect-video w-full bg-black ${live ? '' : 'hidden'}`}
      />
      {status !== 'idle' && (
        <div className="space-y-2 p-3 text-sm">
          <div className="flex items-center justify-between gap-2">
            <p className="min-w-0 truncate font-semibold text-neutral-900">
              {status === 'recording' && (
                <span className="mr-1.5 inline-block h-2 w-2 animate-pulse rounded-full bg-red-500" />
              )}
              {status === 'starting'
                ? 'Opening webcam…'
                : status === 'recording'
                  ? `Recording ${target?.orderNumber ?? ''}`
                  : 'Unboxing video'}
            </p>
            {status === 'recording' && (
              <span className="font-mono text-xs text-neutral-600 tabular-nums">
                {formatDuration(elapsed)} /{' '}
                {formatDuration(RETURNED_PARCEL_VIDEO_MAX_SECONDS)}
              </span>
            )}
          </div>
          {status === 'recording' && (
            <p className="text-xs text-neutral-500">
              Unpack the parcel in front of the webcam. Stops by itself once
              every item is checked. Kept only if an item is missing or
              different.
            </p>
          )}
          {error && <p className="text-xs text-red-600">{error}</p>}
          <div className="flex flex-wrap gap-2">
            {status === 'recording' && (
              <>
                <button
                  type="button"
                  onClick={() => void recorder.stop()}
                  className="rounded-md bg-neutral-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-neutral-700"
                >
                  Stop and save
                </button>
                <button
                  type="button"
                  onClick={recorder.discard}
                  className="rounded-md border border-neutral-200 px-3 py-1.5 text-xs font-medium text-neutral-600 hover:bg-neutral-50"
                >
                  Discard
                </button>
              </>
            )}
            {status === 'error' && (
              <button
                type="button"
                onClick={recorder.dismiss}
                className="rounded-md border border-neutral-200 px-3 py-1.5 text-xs font-medium text-neutral-600 hover:bg-neutral-50"
              >
                Close
              </button>
            )}
          </div>
        </div>
      )}
      {uploads.length > 0 && (
        <ul className="divide-y divide-neutral-100 border-t border-neutral-100 text-xs">
          {uploads.map((u) => (
            <li key={u.id} className="flex items-center gap-2 px-3 py-2">
              <span
                className={`min-w-0 flex-1 truncate ${
                  u.status === 'error'
                    ? 'text-red-600'
                    : u.status === 'saved'
                      ? 'text-emerald-700'
                      : 'text-neutral-600'
                }`}
              >
                {u.status === 'uploading'
                  ? `Saving video for ${u.orderNumber}…`
                  : u.status === 'saved'
                    ? `Video saved for ${u.orderNumber}`
                    : `${u.orderNumber}: ${u.error ?? 'Not saved'}`}
              </span>
              {u.status === 'error' && (
                <>
                  <button
                    type="button"
                    onClick={() => void recorder.retryUpload(u.id)}
                    className="font-semibold text-neutral-900 underline"
                  >
                    Retry
                  </button>
                  <button
                    type="button"
                    onClick={() => recorder.dismissUpload(u.id)}
                    className="text-neutral-500 underline"
                  >
                    Drop
                  </button>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
