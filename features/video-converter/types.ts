export type AsciiColorMode = 'phosphor' | 'white' | 'amber'

/** Built-in ramps plus a user-supplied character set. Characters run dark → bright. */
export type AsciiRampType = 'dense' | 'standard' | 'blocks' | 'binary' | 'matrix' | 'custom'

export interface AsciiConverterConfig {
  /** Number of character columns in the ASCII output */
  cols: number
  /** Contrast multiplier 0.5–2.0 */
  contrast: number
  /** Brightness offset -128 to 128 */
  brightness: number
  /** Color mode of the ASCII output */
  colorMode: AsciiColorMode
  /** Whether the output is inverted (bright chars for dark pixels) */
  invert: boolean
  /** Preset ramp, or `custom` to use `customRamp` */
  rampType: AsciiRampType
  /** Character set used when `rampType` is `custom`, ordered dark → bright */
  customRamp: string
}

export type ConverterStatus = 'idle' | 'loading' | 'playing' | 'paused' | 'error'

export interface ConverterState {
  status: ConverterStatus
  fps: number
  frameCount: number
  /** Playback position in seconds */
  currentTime: number
  /** Media duration in seconds, or 0 before metadata is known */
  duration: number
  errorMessage?: string
}

export type ExportSizeMode = 'original' | 'grid'

export interface ExportOptions {
  sizeMode: ExportSizeMode
  fps?: number
}

export type ExportStatus =
  | 'idle'
  | 'loading-ffmpeg'
  | 'rendering'
  | 'encoding'
  | 'done'
  | 'error'
  | 'cancelled'

export interface ExportState {
  status: ExportStatus
  progress: number
  phase?: 'frames' | 'encode' | 'load-encoder'
  frameIndex?: number
  totalFrames?: number
  downloadFormat?: 'mp4' | 'webm'
  infoMessage?: string
  errorMessage?: string
}
