const FRAME_PROGRESS_START = 70
const FRAME_PROGRESS_RANGE = 30

function getWebmMimeType(): string {
  const candidates = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm']
  return candidates.find(type => MediaRecorder.isTypeSupported(type)) ?? 'video/webm'
}

export interface WebmEncodeOptions {
  onProgress: (progress: number) => void
  shouldAbort?: () => boolean
}

export interface WebmRecorderSession {
  appendFrame: (blob: Blob) => Promise<void>
  finish: () => Promise<Blob>
  cancel: () => void
}

export function openWebmRecorder(
  width: number,
  height: number,
  totalFrames: number,
  options: WebmEncodeOptions,
): WebmRecorderSession {
  if (totalFrames <= 0) {
    throw new Error('No frames to encode')
  }

  if (typeof MediaRecorder === 'undefined') {
    throw new Error('MediaRecorder is not supported in this browser')
  }

  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) {
    throw new Error('Could not create canvas context for WebM encoding')
  }

  const stream = canvas.captureStream(0)
  const track = stream.getVideoTracks()[0]
  const mimeType = getWebmMimeType()
  const recorder = new MediaRecorder(stream, { mimeType })
  const chunks: Blob[] = []
  let appendedFrames = 0
  let stopped = false

  const recorded = new Promise<Blob>((resolve, reject) => {
    recorder.ondataavailable = event => {
      if (event.data.size > 0) chunks.push(event.data)
    }
    recorder.onerror = () => reject(new Error('MediaRecorder failed during WebM encoding'))
    recorder.onstop = () => resolve(new Blob(chunks, { type: mimeType }))
  })

  const stopRecorder = (): void => {
    if (stopped || recorder.state === 'inactive') return
    stopped = true
    recorder.stop()
  }

  recorder.start()

  return {
    async appendFrame(blob: Blob): Promise<void> {
      if (options.shouldAbort?.()) {
        stopRecorder()
        throw new Error('Export cancelled')
      }

      const bitmap = await createImageBitmap(blob)
      ctx.drawImage(bitmap, 0, 0, width, height)
      bitmap.close()

      if ('requestFrame' in track && typeof track.requestFrame === 'function') {
        track.requestFrame()
      }

      appendedFrames += 1
      const progress =
        FRAME_PROGRESS_START + (appendedFrames / totalFrames) * FRAME_PROGRESS_RANGE
      options.onProgress(progress)
    },

    async finish(): Promise<Blob> {
      if (appendedFrames === 0) {
        stopRecorder()
        throw new Error('No frames to encode')
      }

      stopRecorder()
      const blob = await recorded

      if (blob.size === 0) {
        throw new Error('WebM encoding produced an empty file')
      }

      options.onProgress(100)
      return blob
    },

    cancel(): void {
      stopRecorder()
    },
  }
}

export async function encodeFramesToWebm(
  frames: Blob[],
  width: number,
  height: number,
  _fps: number,
  options: WebmEncodeOptions | ((progress: number) => void),
): Promise<Blob> {
  const resolved =
    typeof options === 'function' ? { onProgress: options, shouldAbort: undefined } : options

  if (frames.length === 0) {
    throw new Error('No frames to encode')
  }

  const session = openWebmRecorder(width, height, frames.length, resolved)

  try {
    for (const frame of frames) {
      await session.appendFrame(frame)
    }
    return await session.finish()
  } catch (error) {
    session.cancel()
    throw error
  }
}
