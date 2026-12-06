import { isGenericFontFamily, primaryFontFamily } from './ascii-font'
import { pixelsToAscii } from './ascii-mapper'
import { renderAsciiToImageBitmap } from './ascii-renderer'
import type {
  AsciiErrorResponse,
  AsciiImageResponse,
  AsciiTextResponse,
  AsciiWorkerRequest,
  AsciiWorkerResponse,
} from './ascii-worker-protocol'

interface AsciiWorkerScope {
  onmessage: ((event: MessageEvent<AsciiWorkerRequest>) => void) | null
  postMessage(message: AsciiWorkerResponse, transfer?: Transferable[]): void
  fonts: FontFaceSet
}

const workerScope = globalThis as unknown as AsciiWorkerScope

const loadedFontUrls = new Set<string>()

function convertPixels(request: AsciiWorkerRequest): string[] {
  if (request.width <= 0 || request.height <= 0) {
    throw new Error('Invalid ASCII frame size')
  }

  const data = new Uint8ClampedArray(request.pixels)
  const expected = request.width * request.height * 4
  if (data.length < expected) {
    throw new Error('ASCII pixel buffer is smaller than the frame')
  }

  return pixelsToAscii(
    data,
    request.width,
    request.height,
    request.contrast,
    request.brightness,
    request.invert,
    request.ramp,
  )
}

async function ensureFont(fontFamily: string, fontUrl: string | null): Promise<void> {
  const family = primaryFontFamily(fontFamily)
  if (!fontUrl || !family || isGenericFontFamily(family) || loadedFontUrls.has(fontUrl)) return

  const face = new FontFace(family, `url(${fontUrl})`)
  await face.load()
  workerScope.fonts.add(face)
  loadedFontUrls.add(fontUrl)
}

function postError(id: number, error: unknown): void {
  const message = error instanceof Error ? error.message : 'ASCII worker failed'
  const response: AsciiErrorResponse = { id, kind: 'error', message }
  workerScope.postMessage(response)
}

async function handleRequest(request: AsciiWorkerRequest): Promise<void> {
  try {
    switch (request.kind) {
      case 'text': {
        const response: AsciiTextResponse = {
          id: request.id,
          kind: 'text',
          lines: convertPixels(request),
        }
        workerScope.postMessage(response)
        return
      }
      case 'image': {
        await ensureFont(request.fontFamily, request.fontUrl)
        const bitmap = renderAsciiToImageBitmap(convertPixels(request), {
          width: request.exportWidth,
          height: request.exportHeight,
          cols: request.width,
          rows: request.height,
          colorMode: request.colorMode,
          fontFamily: request.fontFamily,
        })
        const response: AsciiImageResponse = { id: request.id, kind: 'image', bitmap }
        workerScope.postMessage(response, [bitmap])
        return
      }
      default: {
        const unreachable: never = request
        throw new Error(`Unhandled ASCII worker request: ${String(unreachable)}`)
      }
    }
  } catch (error) {
    postError(request.id, error)
  }
}

workerScope.onmessage = (event: MessageEvent<AsciiWorkerRequest>) => {
  void handleRequest(event.data)
}
