import type { AsciiConverterConfig, ExportOptions } from '../types'
import { pixelsToAscii, resolveAsciiRamp } from './ascii-mapper'
import { renderAsciiToCanvas, resolveFontFamily } from './ascii-renderer'
import { getExportDimensions } from './grid-dimensions'
import { openWebCodecsFrameSource } from './webcodecs-frame-source'

const DEFAULT_FPS = 30
const SEEK_TIMEOUT_MS = 10_000
const FRAME_PROGRESS_WEIGHT = 70
const MAX_EXPORT_FRAMES = 3600

export interface FrameGeneratorCallbacks {
  onProgress: (progress: number, frameIndex: number, totalFrames: number) => void
  shouldAbort: () => boolean
  onFrameGenerated: (blob: Blob, frameIndex: number) => void | Promise<void>
}

export interface FrameGeneratorResult {
  width: number
  height: number
  fps: number
  totalFrames: number
}

function seekVideo(video: HTMLVideoElement, time: number): Promise<void> {
  return new Promise((resolve, reject) => {
    if (Math.abs(video.currentTime - time) < 0.001 && video.readyState >= 2) {
      resolve()
      return
    }

    const timeout = setTimeout(() => {
      video.removeEventListener('seeked', onSeeked)
      reject(new Error('Video seek timed out. Try a shorter video or re-export.'))
    }, SEEK_TIMEOUT_MS)

    const onSeeked = () => {
      clearTimeout(timeout)
      video.removeEventListener('seeked', onSeeked)
      resolve()
    }

    video.addEventListener('seeked', onSeeked)
    video.currentTime = Math.min(Math.max(0, time), Math.max(0, video.duration - 0.001))
  })
}

async function waitForVideoFrame(video: HTMLVideoElement): Promise<void> {
  if (video.readyState >= 2) return

  await new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => {
      video.removeEventListener('loadeddata', onReady)
      reject(new Error('Video frame not ready'))
    }, SEEK_TIMEOUT_MS)

    const onReady = () => {
      clearTimeout(timeout)
      video.removeEventListener('loadeddata', onReady)
      resolve()
    }

    video.addEventListener('loadeddata', onReady)
  })
}

function canvasToBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      blob => (blob ? resolve(blob) : reject(new Error('Failed to create frame blob'))),
      'image/png',
    )
  })
}

interface SampleTarget {
  sampleCtx: CanvasRenderingContext2D
  exportCtx: CanvasRenderingContext2D
  exportCanvas: HTMLCanvasElement
  config: AsciiConverterConfig
  width: number
  height: number
  cols: number
  rows: number
  fontFamily: string
}

async function renderSampledFrame(target: SampleTarget): Promise<Blob> {
  const { sampleCtx, exportCtx, exportCanvas, config, width, height, cols, rows, fontFamily } = target
  const imageData = sampleCtx.getImageData(0, 0, cols, rows)
  const lines = pixelsToAscii(
    imageData.data,
    cols,
    rows,
    config.contrast,
    config.brightness,
    config.invert,
    resolveAsciiRamp(config.rampType, config.customRamp),
  )

  renderAsciiToCanvas(exportCtx, lines, {
    width,
    height,
    cols,
    rows,
    colorMode: config.colorMode,
    fontFamily,
  })

  return canvasToBlob(exportCanvas)
}

async function emitSampledFrame(
  target: SampleTarget,
  frameIndex: number,
  totalFrames: number,
  callbacks: FrameGeneratorCallbacks,
): Promise<void> {
  const blob = await renderSampledFrame(target)
  await callbacks.onFrameGenerated(blob, frameIndex)
  callbacks.onProgress(
    ((frameIndex + 1) / totalFrames) * FRAME_PROGRESS_WEIGHT,
    frameIndex + 1,
    totalFrames,
  )
}

function isExportCancelled(error: unknown): boolean {
  return error instanceof Error && error.message === 'Export cancelled'
}

async function captureWithWebCodecs(
  source: Blob,
  fps: number,
  totalFrames: number,
  target: SampleTarget,
  callbacks: FrameGeneratorCallbacks,
): Promise<boolean> {
  const frames = await openWebCodecsFrameSource(source, fps, callbacks.shouldAbort)
  if (!frames) return false

  let emitted = 0
  try {
    for (let i = 0; i < totalFrames; i++) {
      if (callbacks.shouldAbort()) throw new Error('Export cancelled')

      const painted = await frames.paintFrame(target.sampleCtx, target.cols, target.rows, i)
      if (!painted) {
        if (emitted === 0) return false
        throw new Error('WebCodecs frame capture ended before the export finished')
      }

      await emitSampledFrame(target, i, totalFrames, callbacks)
      emitted += 1
    }
    return true
  } catch (error) {
    if (isExportCancelled(error) || emitted > 0) throw error
    console.warn('WebCodecs frame capture failed, using video seeking:', error)
    return false
  } finally {
    frames.close()
  }
}

async function captureBySeeking(
  video: HTMLVideoElement,
  fps: number,
  totalFrames: number,
  target: SampleTarget,
  callbacks: FrameGeneratorCallbacks,
): Promise<void> {
  for (let i = 0; i < totalFrames; i++) {
    if (callbacks.shouldAbort()) throw new Error('Export cancelled')

    await seekVideo(video, i / fps)
    await waitForVideoFrame(video)

    if (video.readyState < 2) {
      throw new Error('Video frame not available for export')
    }

    target.sampleCtx.drawImage(video, 0, 0, target.cols, target.rows)
    await emitSampledFrame(target, i, totalFrames, callbacks)
  }
}

export function validateExportVideo(video: HTMLVideoElement, fps = DEFAULT_FPS): void {
  if (!video.videoWidth) {
    throw new Error('Video not ready for export.')
  }

  if (!Number.isFinite(video.duration) || video.duration <= 0) {
    throw new Error('Cannot export: invalid video duration.')
  }

  const totalFrames = Math.max(1, Math.ceil(video.duration * fps))
  if (totalFrames > MAX_EXPORT_FRAMES) {
    throw new Error(
      `Export limit exceeded (${totalFrames} frames). Maximum is ${MAX_EXPORT_FRAMES} frames (~2 min at 30fps).`,
    )
  }
}

export async function generateAsciiFrames(
  video: HTMLVideoElement,
  config: AsciiConverterConfig,
  options: ExportOptions,
  callbacks: FrameGeneratorCallbacks,
  source?: Blob | null,
): Promise<FrameGeneratorResult> {
  const fps = options.fps ?? DEFAULT_FPS
  validateExportVideo(video, fps)

  const totalFrames = Math.max(1, Math.ceil(video.duration * fps))
  const { width, height, cols, rows } = getExportDimensions(
    video.videoWidth,
    video.videoHeight,
    config.cols,
    options.sizeMode,
  )

  const sampleCanvas = document.createElement('canvas')
  const exportCanvas = document.createElement('canvas')
  exportCanvas.width = width
  exportCanvas.height = height

  const sampleCtx = sampleCanvas.getContext('2d', { willReadFrequently: true })
  const exportCtx = exportCanvas.getContext('2d')
  if (!sampleCtx || !exportCtx) {
    throw new Error('Could not create canvas context')
  }

  const savedTime = video.currentTime
  const wasPlaying = !video.paused
  video.pause()

  const target: SampleTarget = {
    sampleCtx,
    exportCtx,
    exportCanvas,
    config,
    width,
    height,
    cols,
    rows,
    fontFamily: resolveFontFamily(),
  }

  try {
    sampleCanvas.width = cols
    sampleCanvas.height = rows

    const captured =
      source && source.size > 0
        ? await captureWithWebCodecs(source, fps, totalFrames, target, callbacks)
        : false

    if (!captured) {
      await captureBySeeking(video, fps, totalFrames, target, callbacks)
    }
  } finally {
    await seekVideo(video, savedTime).catch(() => {})
    if (wasPlaying) {
      await video.play().catch(() => {})
    }
  }

  return { width, height, fps, totalFrames }
}

export function getExportEstimate(
  video: HTMLVideoElement | null,
  cols: number,
  sizeMode: ExportOptions['sizeMode'],
  fps = DEFAULT_FPS,
): { totalFrames: number; width: number; height: number } | null {
  if (!video || !video.videoWidth || !Number.isFinite(video.duration)) return null

  const { width, height } = getExportDimensions(
    video.videoWidth,
    video.videoHeight,
    cols,
    sizeMode,
  )
  const totalFrames = Math.max(1, Math.ceil(video.duration * fps))

  return { totalFrames, width, height }
}

export { DEFAULT_FPS, MAX_EXPORT_FRAMES }
