import type { AsciiColorMode } from '../types'

const TERMINAL_BG = '#0a0f0a'

const COLOR_MAP: Record<AsciiColorMode, { fill: string; glow?: string }> = {
  phosphor: { fill: '#5cdb7a', glow: '#5cdb7a' },
  white: { fill: 'rgba(255,255,255,0.9)' },
  amber: { fill: '#fbbf24', glow: '#fbbf24' },
}

const MIN_CELL_PX = 6

type AsciiCanvasContext = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D

export function resolveFontFamily(): string {
  if (typeof document !== 'undefined' && document.fonts.check('12px "Space Mono"')) {
    return '"Space Mono", monospace'
  }
  if (typeof console !== 'undefined') {
    console.warn('[ascii-renderer] Space Mono not loaded, using monospace fallback')
  }
  return 'monospace'
}

export interface RenderAsciiOptions {
  width: number
  height: number
  cols: number
  rows: number
  colorMode: AsciiColorMode
  fontFamily?: string
}

export function renderAsciiToCanvas(
  ctx: CanvasRenderingContext2D,
  lines: string[],
  options: RenderAsciiOptions,
): void {
  const {
    width,
    height,
    cols,
    rows,
    colorMode,
    fontFamily = '"Space Mono", monospace',
  } = options

  const charW = width / cols
  const charH = height / rows

  if (charH < MIN_CELL_PX) {
    const scaleW = cols * MIN_CELL_PX
    const scaleH = rows * MIN_CELL_PX
    const offscreen = document.createElement('canvas')
    offscreen.width = scaleW
    offscreen.height = scaleH
    const offCtx = offscreen.getContext('2d')
    if (!offCtx) return

    drawAscii(offCtx, lines, {
      width: scaleW,
      height: scaleH,
      cols,
      rows,
      colorMode,
      fontFamily,
    })

    ctx.imageSmoothingEnabled = false
    ctx.drawImage(offscreen, 0, 0, width, height)
    return
  }

  drawAscii(ctx, lines, { width, height, cols, rows, colorMode, fontFamily })
}

/** Paints ASCII into an ImageBitmap. Safe to call from a worker (no document). */
export function renderAsciiToImageBitmap(
  lines: string[],
  options: RenderAsciiOptions,
): ImageBitmap {
  const { width, height, cols, rows } = options
  const canvas = new OffscreenCanvas(width, height)
  const ctx = canvas.getContext('2d')
  if (!ctx) {
    throw new Error('Could not create offscreen canvas context')
  }

  const charH = height / rows
  if (charH < MIN_CELL_PX) {
    const scaleW = cols * MIN_CELL_PX
    const scaleH = rows * MIN_CELL_PX
    const offscreen = new OffscreenCanvas(scaleW, scaleH)
    const offCtx = offscreen.getContext('2d')
    if (!offCtx) {
      throw new Error('Could not create offscreen canvas context')
    }

    drawAscii(offCtx, lines, {
      ...options,
      width: scaleW,
      height: scaleH,
    })

    ctx.imageSmoothingEnabled = false
    ctx.drawImage(offscreen, 0, 0, width, height)
  } else {
    drawAscii(ctx, lines, options)
  }

  return canvas.transferToImageBitmap()
}

function drawAscii(
  ctx: AsciiCanvasContext,
  lines: string[],
  options: RenderAsciiOptions,
): void {
  const { width, height, cols, rows, colorMode, fontFamily = '"Space Mono", monospace' } =
    options

  const colors = COLOR_MAP[colorMode]
  const charH = height / rows
  const fontSize = charH

  ctx.fillStyle = TERMINAL_BG
  ctx.fillRect(0, 0, width, height)

  ctx.fillStyle = colors.fill
  ctx.font = `${fontSize}px ${fontFamily}`
  ctx.textBaseline = 'top'

  if (colors.glow) {
    ctx.shadowColor = colors.glow
    ctx.shadowBlur = Math.max(2, fontSize * 0.15)
  } else {
    ctx.shadowBlur = 0
  }

  for (let y = 0; y < lines.length; y++) {
    ctx.fillText(lines[y], 0, y * charH)
  }

  ctx.shadowBlur = 0
}
