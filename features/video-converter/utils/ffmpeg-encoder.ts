import { fetchFile, toBlobURL } from '@ffmpeg/util'
import { createFFmpegInstance, type FFmpegInstance } from './ffmpeg-loader'
import { sourceHasAudioTrack } from './source-audio'

const INIT_TIMEOUT_MS = 30_000
const BLOB_PREP_TIMEOUT_MS = 90_000
const COLD_LOAD_TIMEOUT_MS = 120_000

let ffmpegInstance: FFmpegInstance | null = null
let loadPromise: Promise<FFmpegInstance> | null = null

export interface FfmpegLoadOptions {
  onLoadProgress?: (message: string) => void
  signal?: AbortSignal
}

export interface EncodeMp4LoadOptions extends FfmpegLoadOptions {
  /** Original upload. Its audio track is muxed when the file has one. */
  sourceFile?: File | null
}

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms)
    promise
      .then(value => {
        clearTimeout(timer)
        resolve(value)
      })
      .catch(error => {
        clearTimeout(timer)
        reject(error)
      })
  })
}

function getFfmpegBaseUrl(): string {
  return typeof window !== 'undefined' ? `${window.location.origin}/ffmpeg` : '/ffmpeg'
}

function getOrigin(): string {
  return typeof window !== 'undefined' ? window.location.origin : ''
}

function attachLoadLogger(ffmpeg: FFmpegInstance, onLoadProgress?: (message: string) => void): void {
  if (!onLoadProgress) return
  ffmpeg.on('log', ({ message }) => {
    onLoadProgress(message)
  })
}

async function loadWithDirectUrls(
  ffmpeg: FFmpegInstance,
  options: FfmpegLoadOptions,
): Promise<void> {
  const origin = getOrigin()
  const base = `${origin}/ffmpeg`

  await withTimeout(
    ffmpeg.load(
      {
        classWorkerURL: `${origin}/ffmpeg/esm/worker.js`,
        coreURL: `${base}/ffmpeg-core.js`,
        wasmURL: `${base}/ffmpeg-core.wasm`,
      },
      { signal: options.signal },
    ),
    COLD_LOAD_TIMEOUT_MS,
    'Encoder load timed out. Try reloading the page.',
  )
}

async function loadWithBlobUrls(
  ffmpeg: FFmpegInstance,
  options: FfmpegLoadOptions,
): Promise<void> {
  const baseURL = getFfmpegBaseUrl()
  const origin = getOrigin()

  const [coreURL, wasmURL] = await withTimeout(
    Promise.all([
      toBlobURL(`${baseURL}/ffmpeg-core.js`, 'text/javascript'),
      toBlobURL(`${baseURL}/ffmpeg-core.wasm`, 'application/wasm'),
    ]),
    BLOB_PREP_TIMEOUT_MS,
    'Encoder download timed out. Try reloading the page.',
  )

  await withTimeout(
    ffmpeg.load(
      {
        classWorkerURL: `${origin}/ffmpeg/esm/worker.js`,
        coreURL,
        wasmURL,
      },
      { signal: options.signal },
    ),
    INIT_TIMEOUT_MS,
    'Encoder initialization timed out. Try reloading the page.',
  )
}

async function loadFFmpeg(options: FfmpegLoadOptions = {}): Promise<FFmpegInstance> {
  if (ffmpegInstance?.loaded) return ffmpegInstance
  if (loadPromise) return loadPromise

  loadPromise = (async () => {
    const ffmpeg = await createFFmpegInstance()
    attachLoadLogger(ffmpeg, options.onLoadProgress)

    try {
      await loadWithDirectUrls(ffmpeg, options)
    } catch (directError) {
      if (options.signal?.aborted) throw directError
      ffmpeg.terminate()
      const retryFfmpeg = await createFFmpegInstance()
      attachLoadLogger(retryFfmpeg, options.onLoadProgress)
      await loadWithBlobUrls(retryFfmpeg, options)
      ffmpegInstance = retryFfmpeg
      return retryFfmpeg
    }

    ffmpegInstance = ffmpeg
    return ffmpeg
  })()

  try {
    return await loadPromise
  } catch (error) {
    loadPromise = null
    if (ffmpegInstance) {
      ffmpegInstance.terminate()
      ffmpegInstance = null
    }
    throw error
  }
}

export function resetFFmpegCache(): void {
  if (ffmpegInstance) {
    try {
      ffmpegInstance.terminate()
    } catch {
      // ignore termination errors on stale instances
    }
  }
  ffmpegInstance = null
  loadPromise = null
}

const SOURCE_MEDIA_NAME = 'input_source.mp4'

type Mp4EncodeMode = 'video-only' | 'with-audio'

function asciiFrameFileName(frameIndex: number): string {
  return `frame_${String(frameIndex + 1).padStart(4, '0')}.png`
}

function mp4EncodeArgs(fps: number, mode: Mp4EncodeMode): string[] {
  const frameRate = String(fps)
  switch (mode) {
    case 'video-only':
      return [
        '-framerate',
        frameRate,
        '-i',
        'frame_%04d.png',
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        '-y',
        'output.mp4',
      ]
    case 'with-audio':
      return [
        '-framerate',
        frameRate,
        '-i',
        'frame_%04d.png',
        '-i',
        SOURCE_MEDIA_NAME,
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        '-c:a',
        'aac',
        '-map',
        '0:v:0',
        '-map',
        '1:a:0?',
        '-shortest',
        '-y',
        'output.mp4',
      ]
    default: {
      const unreachable: never = mode
      throw new Error(`Unhandled MP4 encode mode: ${String(unreachable)}`)
    }
  }
}

function bytesFromFileData(data: Uint8Array | string): Uint8Array {
  if (typeof data === 'string') {
    throw new Error('MP4 encoding produced a text file instead of binary data')
  }
  return data
}

async function cleanupFrameFiles(ffmpeg: FFmpegInstance, frameCount: number): Promise<void> {
  for (let i = 0; i < frameCount; i++) {
    await ffmpeg.deleteFile(asciiFrameFileName(i)).catch(() => {})
  }
  await ffmpeg.deleteFile('output.mp4').catch(() => {})
}

export async function writeAsciiFrame(
  blob: Blob,
  frameIndex: number,
  signal?: AbortSignal,
): Promise<void> {
  if (signal?.aborted) {
    throw new DOMException('Export cancelled', 'AbortError')
  }

  const ffmpeg = await loadFFmpeg({ signal })
  await ffmpeg.writeFile(asciiFrameFileName(frameIndex), await fetchFile(blob), { signal })
}

export async function deleteStreamedAsciiFrames(frameCount: number): Promise<void> {
  if (!ffmpegInstance?.loaded || frameCount <= 0) return
  await cleanupFrameFiles(ffmpegInstance, frameCount)
}

export async function encodeWrittenFramesToMp4(
  frameCount: number,
  fps: number,
  onProgress: (progress: number) => void,
  loadOptions?: EncodeMp4LoadOptions,
): Promise<Blob> {
  if (frameCount <= 0) {
    throw new Error('No frames to encode')
  }

  const { sourceFile, ...ffmpegOptions } = loadOptions ?? {}
  const ffmpeg = await loadFFmpeg(ffmpegOptions)
  const signal = loadOptions?.signal
  let wroteSource = false

  try {
    if (signal?.aborted) {
      throw new DOMException('Export cancelled', 'AbortError')
    }

    let encodeMode: Mp4EncodeMode = 'video-only'
    if (sourceFile && sourceFile.size > 0) {
      const sourceBytes = await fetchFile(sourceFile)
      if (signal?.aborted) {
        throw new DOMException('Export cancelled', 'AbortError')
      }
      if (sourceHasAudioTrack(sourceBytes)) {
        wroteSource = true
        await ffmpeg.writeFile(SOURCE_MEDIA_NAME, sourceBytes, { signal })
        encodeMode = 'with-audio'
      }
    }

    const exitCode = await ffmpeg.exec(mp4EncodeArgs(fps, encodeMode), -1, { signal })
    if (exitCode !== 0) {
      throw new Error(`MP4 encoding failed (ffmpeg exit ${exitCode})`)
    }

    onProgress(95)

    const data = await ffmpeg.readFile('output.mp4', 'binary', { signal })
    const mp4Blob = new Blob([bytesFromFileData(data)], { type: 'video/mp4' })

    if (mp4Blob.size === 0) {
      throw new Error('MP4 encoding produced an empty file')
    }

    onProgress(100)
    return mp4Blob
  } finally {
    if (wroteSource) {
      await ffmpeg.deleteFile(SOURCE_MEDIA_NAME).catch(() => {})
    }
    await cleanupFrameFiles(ffmpeg, frameCount)
  }
}

export function isFfmpegLoaded(): boolean {
  return ffmpegInstance?.loaded === true
}

export async function preloadFFmpeg(options: FfmpegLoadOptions = {}): Promise<void> {
  await loadFFmpeg(options)
}

export function downloadBlob(blob: Blob, filename: string): void {
  if (blob.size === 0) {
    throw new Error('Cannot download an empty file')
  }

  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  anchor.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export function buildExportFilename(
  sourceName: string,
  sizeMode: string,
  extension: 'mp4' | 'webm' = 'mp4',
): string {
  const base = sourceName.replace(/\.[^.]+$/, '') || 'video'
  const sanitized = base.replace(/[^a-zA-Z0-9_-]/g, '_')
  return `ascii-flux-${sanitized}-${sizeMode}.${extension}`
}
