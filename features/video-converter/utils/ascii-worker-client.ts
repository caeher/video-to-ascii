import type {
  AsciiImageJob,
  AsciiTextJob,
  AsciiWorkerRequest,
  AsciiWorkerResponse,
} from './ascii-worker-protocol'

const WORKER_TIMEOUT_MS = 10_000

interface PendingWorkerRequest {
  resolve: (response: AsciiWorkerResponse) => void
  reject: (error: Error) => void
  cancelTimer: () => void
}

/** Copies only when the canvas buffer cannot be transferred as-is. */
export function toTransferablePixels(data: Uint8ClampedArray): ArrayBuffer {
  const buffer = data.buffer
  if (
    buffer instanceof ArrayBuffer &&
    data.byteOffset === 0 &&
    data.byteLength === buffer.byteLength
  ) {
    return buffer
  }

  const copy = new ArrayBuffer(data.byteLength)
  new Uint8ClampedArray(copy).set(data)
  return copy
}

export function createAsciiWorker(): Worker | null {
  if (typeof window === 'undefined') return null
  if (typeof Worker === 'undefined') {
    console.warn('[ascii-worker] Web worker unavailable, converting on the main thread')
    return null
  }

  try {
    return new Worker(new URL('./ascii.worker.ts', import.meta.url))
  } catch (error) {
    console.warn('[ascii-worker] Web worker unavailable, converting on the main thread', error)
    return null
  }
}

export class AsciiWorkerSession {
  private readonly worker: Worker
  private readonly pending = new Map<number, PendingWorkerRequest>()
  private nextId = 1
  private disposedFlag = false
  private failedFlag = false

  constructor(worker: Worker) {
    this.worker = worker
    worker.addEventListener('message', this.onMessage)
    worker.addEventListener('error', this.onError)
  }

  get disposed(): boolean {
    return this.disposedFlag
  }

  get failed(): boolean {
    return this.failedFlag
  }

  convertText(job: AsciiTextJob): Promise<string[]> {
    const request: AsciiWorkerRequest = { ...job, id: this.nextId++, kind: 'text' }
    return this.post(request, [request.pixels]).then(response => {
      switch (response.kind) {
        case 'text':
          return response.lines
        case 'image':
          response.bitmap.close()
          throw new Error('ASCII worker returned an image for a text request')
        case 'error':
          throw new Error(response.message)
        default: {
          const unreachable: never = response
          throw new Error(`Unhandled ASCII worker response: ${String(unreachable)}`)
        }
      }
    })
  }

  convertImage(job: AsciiImageJob): Promise<ImageBitmap> {
    const request: AsciiWorkerRequest = { ...job, id: this.nextId++, kind: 'image' }
    return this.post(request, [request.pixels]).then(response => {
      switch (response.kind) {
        case 'image':
          return response.bitmap
        case 'text':
          throw new Error('ASCII worker returned text for an image request')
        case 'error':
          throw new Error(response.message)
        default: {
          const unreachable: never = response
          throw new Error(`Unhandled ASCII worker response: ${String(unreachable)}`)
        }
      }
    })
  }

  dispose(): void {
    if (this.disposedFlag) return
    this.disposedFlag = true
    this.worker.removeEventListener('message', this.onMessage)
    this.worker.removeEventListener('error', this.onError)
    this.worker.terminate()
    this.rejectAll(new Error('ASCII worker disposed'))
  }

  private post(request: AsciiWorkerRequest, transfer: Transferable[]): Promise<AsciiWorkerResponse> {
    if (this.disposedFlag || this.failedFlag) {
      return Promise.reject(new Error('ASCII worker is unavailable'))
    }

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (!this.pending.has(request.id)) return
        this.pending.delete(request.id)
        this.failedFlag = true
        reject(new Error('ASCII worker timed out'))
      }, WORKER_TIMEOUT_MS)

      this.pending.set(request.id, {
        resolve: response => {
          clearTimeout(timer)
          resolve(response)
        },
        reject: error => {
          clearTimeout(timer)
          reject(error)
        },
        cancelTimer: () => clearTimeout(timer),
      })

      try {
        this.worker.postMessage(request, transfer)
      } catch (error) {
        const pending = this.pending.get(request.id)
        this.pending.delete(request.id)
        pending?.cancelTimer()
        reject(error instanceof Error ? error : new Error('Failed to post ASCII frame'))
      }
    })
  }

  private readonly onMessage = (event: MessageEvent<AsciiWorkerResponse>): void => {
    const response = event.data
    if (!response || typeof response.id !== 'number') return

    const pending = this.pending.get(response.id)
    if (!pending) {
      if (response.kind === 'image') response.bitmap.close()
      return
    }

    this.pending.delete(response.id)
    pending.resolve(response)
  }

  private readonly onError = (event: ErrorEvent): void => {
    this.failedFlag = true
    const message = event.message || 'ASCII worker failed'
    console.warn('[ascii-worker] Web worker failed, converting on the main thread', message)
    this.rejectAll(new Error(message))
  }

  private rejectAll(error: Error): void {
    for (const pending of this.pending.values()) {
      pending.cancelTimer()
      pending.reject(error)
    }
    this.pending.clear()
  }
}
