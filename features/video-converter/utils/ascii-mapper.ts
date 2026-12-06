import type { AsciiRampType } from '../types'

/**
 * Built-in character ramps, ordered dark → bright.
 * Dense matches the original hardcoded set.
 */
export const ASCII_RAMP_PRESETS = {
  dense: ' .\'`^",:;Il!i><~+_-?][}{1)(|\\^/tfjrxnuvczXYUJCLQ0OZmwqpdbkhao*#MW&8%B@$',
  standard: ' .:-=+*#%@',
  blocks: ' ░▒▓█',
  binary: ' 01',
  matrix: ' 0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ',
} as const

function sanitizeCustomRamp(customRamp: string): string {
  return customRamp.replace(/[\r\n\t]/g, '')
}

/**
 * Resolves the character ramp for a preset or a custom set.
 * An empty custom set falls back to the dense ramp so output stays drawable.
 */
export function resolveAsciiRamp(rampType: AsciiRampType, customRamp: string): string {
  switch (rampType) {
    case 'dense':
    case 'standard':
    case 'blocks':
    case 'binary':
    case 'matrix':
      return ASCII_RAMP_PRESETS[rampType]
    case 'custom': {
      const sanitized = sanitizeCustomRamp(customRamp)
      return sanitized.length > 0 ? sanitized : ASCII_RAMP_PRESETS.dense
    }
    default: {
      const unreachable: never = rampType
      return unreachable
    }
  }
}

/**
 * Returns the ASCII character that corresponds to a brightness value 0–255.
 * `ramp` is ordered dark → bright.
 */
export function brightnessToChar(brightness: number, invert: boolean, ramp: string): string {
  const chars = ramp.length > 0 ? ramp : ASCII_RAMP_PRESETS.dense
  const lastIndex = chars.length - 1
  const b = Math.max(0, Math.min(255, brightness))
  const index = invert
    ? Math.floor(((255 - b) / 255) * lastIndex)
    : Math.floor((b / 255) * lastIndex)
  return chars[index] ?? chars[0]
}

/**
 * Applies contrast and brightness adjustments to a 0-255 value.
 */
export function adjustPixel(value: number, contrast: number, brightness: number): number {
  // Contrast: pivot at 128
  let v = (value - 128) * contrast + 128
  // Brightness offset
  v += brightness
  return Math.max(0, Math.min(255, v))
}

/**
 * Converts RGBA pixel data from a canvas into a 2D array of ASCII chars.
 * `ramp` defaults to the dense preset so existing callers keep the original look.
 */
export function pixelsToAscii(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  contrast: number,
  brightness: number,
  invert: boolean,
  ramp: string = ASCII_RAMP_PRESETS.dense,
): string[] {
  const lines: string[] = []
  const chars = ramp.length > 0 ? ramp : ASCII_RAMP_PRESETS.dense

  for (let y = 0; y < height; y++) {
    let line = ''
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4
      const r = data[i]
      const g = data[i + 1]
      const b = data[i + 2]
      // Luminance (perceptual grayscale)
      const luma = 0.299 * r + 0.587 * g + 0.114 * b
      const adjusted = adjustPixel(luma, contrast, brightness)
      line += brightnessToChar(adjusted, invert, chars)
    }
    lines.push(line)
  }

  return lines
}
