import type { AsciiColorMode } from '../types'

export interface AsciiPixelMessage {
  pixels: ArrayBuffer
  width: number
  height: number
  contrast: number
  brightness: number
  invert: boolean
  /** Resolved character ramp, ordered dark → bright. */
  ramp: string
}

export interface AsciiTextRequest extends AsciiPixelMessage {
  id: number
  kind: 'text'
}

export interface AsciiImageRequest extends AsciiPixelMessage {
  id: number
  kind: 'image'
  colorMode: AsciiColorMode
  exportWidth: number
  exportHeight: number
  fontFamily: string
  /** Same-origin font file. Null when the family is generic, such as monospace. */
  fontUrl: string | null
}

export type AsciiWorkerRequest = AsciiTextRequest | AsciiImageRequest

export type AsciiTextJob = Omit<AsciiTextRequest, 'id'>
export type AsciiImageJob = Omit<AsciiImageRequest, 'id'>

export interface AsciiTextResponse {
  id: number
  kind: 'text'
  lines: string[]
}

export interface AsciiImageResponse {
  id: number
  kind: 'image'
  bitmap: ImageBitmap
}

export interface AsciiErrorResponse {
  id: number
  kind: 'error'
  message: string
}

export type AsciiWorkerResponse = AsciiTextResponse | AsciiImageResponse | AsciiErrorResponse
