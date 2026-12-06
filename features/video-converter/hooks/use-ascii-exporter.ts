'use client'

import { useCallback, useRef, useState } from 'react'
import type { RefObject } from 'react'
import type { AsciiConverterConfig, ExportOptions, ExportState } from '../types'
import { getExportDimensions } from '../utils/grid-dimensions'
import {
  DEFAULT_FPS,
  generateAsciiFrames,
  validateExportVideo,
} from '../utils/frame-generator'
import {
  buildExportFilename,
  deleteStreamedAsciiFrames,
  downloadBlob,
  encodeWrittenFramesToMp4,
  isFfmpegLoaded,
  preloadFFmpeg,
  resetFFmpegCache,
  writeAsciiFrame,
} from '../utils/ffmpeg-encoder'
import { openWebmRecorder } from '../utils/webm-recorder'

interface UseAsciiExporterOptions {
  videoRef: RefObject<HTMLVideoElement | null>
  sourceFileRef: RefObject<File | null>
  config: AsciiConverterConfig
  sourceFileName: string
  onExportStart: () => void
  onExportEnd: () => void
  pause: () => void
}

const INITIAL_STATE: ExportState = {
  status: 'idle',
  progress: 0,
}

const EXPORT_CANCELLED = 'Export cancelled'

class AsciiFrameWriteError extends Error {
  constructor(cause: unknown) {
    const message = cause instanceof Error ? cause.message : 'Failed to write export frame'
    super(message, { cause })
    this.name = 'AsciiFrameWriteError'
  }
}

function isExportCancelled(error: unknown): boolean {
  if (error instanceof Error && error.message === EXPORT_CANCELLED) return true
  if (error instanceof DOMException && error.name === 'AbortError') return true
  return false
}

function getMp4FallbackMessage(error: unknown): string {
  const detail =
    error instanceof Error ? error.message : 'Unknown encoder error'
  return `MP4 encoder unavailable (${detail}). Downloading WebM instead.`
}

function mapErrorMessage(message: string): string {
  if (message.includes('timed out')) {
    return `${message} Try a shorter clip or reload the page.`
  }
  if (message.includes('Encoder load')) {
    return `${message} MP4 may fall back to WebM automatically.`
  }
  return message
}

export function useAsciiExporter({
  videoRef,
  sourceFileRef,
  config,
  sourceFileName,
  onExportStart,
  onExportEnd,
  pause,
}: UseAsciiExporterOptions) {
  const [exportState, setExportState] = useState<ExportState>(INITIAL_STATE)
  const [isCancelling, setIsCancelling] = useState(false)
  const abortRef = useRef(false)
  const abortControllerRef = useRef<AbortController | null>(null)
  const lastOptionsRef = useRef<ExportOptions | null>(null)

  const cancelExport = useCallback(() => {
    abortRef.current = true
    setIsCancelling(true)
    abortControllerRef.current?.abort()
    resetFFmpegCache()
  }, [])

  const exportVideo = useCallback(
    async (options: ExportOptions) => {
      const video = videoRef.current
      if (!video) {
        setExportState({
          status: 'error',
          progress: 0,
          errorMessage: 'No video loaded for export.',
        })
        return
      }

      if (video.duration > 120) {
        const confirmed = window.confirm(
          `This video is ${Math.round(video.duration)}s long. Export may use significant memory and take several minutes. Continue?`,
        )
        if (!confirmed) return
      }

      lastOptionsRef.current = options
      abortRef.current = false
      setIsCancelling(false)
      abortControllerRef.current = new AbortController()
      const { signal } = abortControllerRef.current

      onExportStart()
      pause()

      try {
        await document.fonts.load('12px "Space Mono"').catch(() => {})
        await document.fonts.ready

        const fps = options.fps ?? DEFAULT_FPS
        validateExportVideo(video, fps)
        const { width, height } = getExportDimensions(
          video.videoWidth,
          video.videoHeight,
          config.cols,
          options.sizeMode,
        )
        const totalFrames = Math.max(1, Math.ceil(video.duration * fps))

        const exportViaWebm = async (fallbackMessage: string): Promise<Blob> => {
          const session = openWebmRecorder(width, height, totalFrames, {
            onProgress: progress => {
              setExportState({
                status: 'encoding',
                progress,
                phase: 'encode',
                totalFrames,
                downloadFormat: 'webm',
                infoMessage: fallbackMessage,
              })
            },
            shouldAbort: () => abortRef.current,
          })

          try {
            setExportState({
              status: 'encoding',
              progress: 70,
              phase: 'encode',
              totalFrames,
              downloadFormat: 'webm',
              infoMessage: fallbackMessage,
            })

            await generateAsciiFrames(video, config, { ...options, fps }, {
              onProgress: () => undefined,
              shouldAbort: () => abortRef.current,
              onFrameGenerated: blob => session.appendFrame(blob),
            }, sourceFileRef.current)

            if (abortRef.current) throw new Error(EXPORT_CANCELLED)
            return await session.finish()
          } catch (error) {
            session.cancel()
            throw error
          }
        }

        let downloadFormat: 'mp4' | 'webm' = 'mp4'
        let infoMessage: string | undefined
        let outputBlob: Blob | null = null

        if (!isFfmpegLoaded()) {
          setExportState({
            status: 'loading-ffmpeg',
            progress: 0,
            phase: 'load-encoder',
            totalFrames,
            infoMessage: 'First export downloads ~31 MB encoder — may take 1–2 min',
          })
        }

        let ffmpegReady = false
        try {
          await preloadFFmpeg({ signal })
          if (abortRef.current) throw new Error(EXPORT_CANCELLED)
          ffmpegReady = true
        } catch (loadError) {
          if (isExportCancelled(loadError) || abortRef.current) {
            throw new Error(EXPORT_CANCELLED)
          }

          console.warn('MP4 export failed, falling back to WebM:', loadError)
          resetFFmpegCache()
          const fallbackMessage = getMp4FallbackMessage(loadError)
          outputBlob = await exportViaWebm(fallbackMessage)
          downloadFormat = 'webm'
          infoMessage = fallbackMessage.replace(
            'Downloading WebM instead.',
            'Downloaded WebM instead.',
          )
        }

        if (ffmpegReady) {
          let writtenFrames = 0
          let mp4Error: unknown = null

          try {
            setExportState({ status: 'rendering', progress: 0, phase: 'frames', totalFrames })

            await generateAsciiFrames(video, config, { ...options, fps }, {
              onProgress: (progress, frameIndex, frameTotal) => {
                setExportState({
                  status: 'rendering',
                  progress,
                  phase: 'frames',
                  frameIndex,
                  totalFrames: frameTotal,
                })
              },
              shouldAbort: () => abortRef.current,
              onFrameGenerated: async (blob, frameIndex) => {
                try {
                  await writeAsciiFrame(blob, frameIndex, signal)
                  writtenFrames = frameIndex + 1
                } catch (error) {
                  if (isExportCancelled(error)) throw error
                  throw new AsciiFrameWriteError(error)
                }
              },
            }, sourceFileRef.current)
          } catch (error) {
            if (isExportCancelled(error) || abortRef.current) {
              throw new Error(EXPORT_CANCELLED)
            }
            if (error instanceof AsciiFrameWriteError) {
              mp4Error = error
            } else {
              await deleteStreamedAsciiFrames(writtenFrames)
              throw error
            }
          }

          if (!mp4Error) {
            try {
              if (abortRef.current) throw new Error(EXPORT_CANCELLED)

              setExportState({
                status: 'encoding',
                progress: 70,
                phase: 'encode',
                totalFrames,
              })

              outputBlob = await encodeWrittenFramesToMp4(
                writtenFrames,
                fps,
                progress => {
                  setExportState({
                    status: 'encoding',
                    progress,
                    phase: 'encode',
                    totalFrames,
                    downloadFormat: 'mp4',
                  })
                },
                { signal, sourceFile: sourceFileRef.current },
              )
            } catch (encodeError) {
              if (isExportCancelled(encodeError) || abortRef.current) {
                throw new Error(EXPORT_CANCELLED)
              }
              mp4Error = encodeError
            }
          }

          if (mp4Error) {
            console.warn('MP4 export failed, falling back to WebM:', mp4Error)
            resetFFmpegCache()
            if (abortRef.current) throw new Error(EXPORT_CANCELLED)

            const fallbackMessage = getMp4FallbackMessage(mp4Error)
            outputBlob = await exportViaWebm(fallbackMessage)
            downloadFormat = 'webm'
            infoMessage = fallbackMessage.replace(
              'Downloading WebM instead.',
              'Downloaded WebM instead.',
            )
          }
        }

        if (!outputBlob) {
          throw new Error('Export failed unexpectedly.')
        }

        if (abortRef.current) throw new Error(EXPORT_CANCELLED)

        const filename = buildExportFilename(
          sourceFileName || 'video',
          options.sizeMode,
          downloadFormat,
        )
        downloadBlob(outputBlob, filename)

        setExportState({
          status: 'done',
          progress: 100,
          downloadFormat,
          infoMessage,
        })
        setTimeout(() => setExportState(INITIAL_STATE), 4000)
      } catch (error) {
        if (isExportCancelled(error)) {
          setExportState({ status: 'cancelled', progress: 0 })
          setTimeout(() => setExportState(INITIAL_STATE), 2000)
        } else {
          console.error('Video export error:', error)
          const message =
            error instanceof Error ? error.message : 'Export failed unexpectedly.'
          setExportState({
            status: 'error',
            progress: 0,
            errorMessage: mapErrorMessage(message),
          })
        }
      } finally {
        setIsCancelling(false)
        abortControllerRef.current = null
        onExportEnd()
      }
    },
    [videoRef, sourceFileRef, config, sourceFileName, onExportStart, onExportEnd, pause],
  )

  const retryExport = useCallback(() => {
    if (lastOptionsRef.current) {
      resetFFmpegCache()
      setExportState(INITIAL_STATE)
      exportVideo(lastOptionsRef.current)
    }
  }, [exportVideo])

  return { exportState, exportVideo, cancelExport, retryExport, isCancelling }
}
