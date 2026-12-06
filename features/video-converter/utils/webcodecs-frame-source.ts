import {
  Log,
  MP4BoxBuffer,
  MultiBufferStream,
  VisualSampleEntry,
  createFile,
} from 'mp4box'
import type { ISOFile, Matrix, Movie, Sample, Track } from 'mp4box'

const DECODE_TIMEOUT_MS = 10_000
const MAX_PENDING_FRAMES = 2
const MAX_DECODE_QUEUE = 16
const EMPTY_SAMPLE = new Uint8Array(0)

const ISO_BMFF_TYPES = new Set(['ftyp', 'styp', 'moov', 'mdat', 'free', 'skip', 'wide', 'pnot'])

const FRAME_ROTATIONS = [0, 90, 180, 270] as const
type FrameRotation = (typeof FRAME_ROTATIONS)[number]

interface EncodedSample {
  type: EncodedVideoChunkType
  timestamp: number
  duration: number
  data: Uint8Array
}

interface DemuxedVideo {
  config: VideoDecoderConfig
  rotation: FrameRotation
  /** Microseconds to add so export time 0 matches the media timeline. */
  timelineOffsetUs: number
  samples: EncodedSample[]
}

export interface WebCodecsFrameSource {
  paintFrame(
    ctx: CanvasRenderingContext2D,
    cols: number,
    rows: number,
    frameIndex: number,
  ): Promise<boolean>
  close(): void
}

function isVideoDecoderSupported(): boolean {
  return typeof VideoDecoder !== 'undefined'
}

function isIsoBmff(data: Uint8Array): boolean {
  if (data.byteLength < 8) return false
  const boxType = String.fromCharCode(data[4] ?? 0, data[5] ?? 0, data[6] ?? 0, data[7] ?? 0)
  return ISO_BMFF_TYPES.has(boxType)
}

function rotationFromMatrix(matrix: Matrix | undefined): FrameRotation {
  if (!matrix || matrix.length < 5) return 0

  const magnitude = Math.max(
    Math.abs(matrix[0] ?? 0),
    Math.abs(matrix[1] ?? 0),
    Math.abs(matrix[3] ?? 0),
    Math.abs(matrix[4] ?? 0),
  )
  const scale = magnitude > 2 ? 65536 : 1
  const a = Math.round((matrix[0] ?? 0) / scale)
  const b = Math.round((matrix[1] ?? 0) / scale)
  const c = Math.round((matrix[3] ?? 0) / scale)
  const d = Math.round((matrix[4] ?? 0) / scale)

  if (a === 0 && b === 1 && c === -1 && d === 0) return 90
  if (a === -1 && b === 0 && c === 0 && d === -1) return 180
  if (a === 0 && b === -1 && c === 1 && d === 0) return 270
  return 0
}

function timelineOffsetUs(track: Track): number {
  const edit = track.edits?.[0]
  if (!edit || edit.media_time < 0 || track.timescale <= 0) return 0
  return Math.round((edit.media_time * 1_000_000) / track.timescale)
}

function serializeCodecBox(box: { write(stream: MultiBufferStream): void }): Uint8Array | undefined {
  const stream = new MultiBufferStream()
  box.write(stream)
  const written = stream.byteLength
  if (written <= 8) return undefined
  return new Uint8Array(stream.buffer.slice(8, written))
}

function descriptionFromEntry(entry: VisualSampleEntry): Uint8Array | undefined {
  if (entry.avcC) return serializeCodecBox(entry.avcC)
  if (entry.hvcC) return serializeCodecBox(entry.hvcC)
  if (entry.vpcC) return serializeCodecBox(entry.vpcC)
  if (entry.av1C) return serializeCodecBox(entry.av1C)
  if (entry.vvcC) return serializeCodecBox(entry.vvcC)
  return undefined
}

function codecDescription(file: ISOFile, trackId: number): Uint8Array | undefined {
  const trak = file.getTrackById(trackId)
  const entries = trak.mdia?.minf?.stbl?.stsd?.entries
  if (!entries) return undefined

  for (const entry of entries) {
    if (!(entry instanceof VisualSampleEntry)) continue
    const description = descriptionFromEntry(entry)
    if (description) return description
  }

  return undefined
}

function copyEncodedSample(sample: Sample): EncodedSample | null {
  if (!sample.data || sample.data.byteLength === 0 || sample.timescale <= 0) return null

  const data = new Uint8Array(sample.data.byteLength)
  data.set(sample.data)

  return {
    type: sample.is_sync ? 'key' : 'delta',
    timestamp: Math.max(0, Math.round((sample.cts * 1_000_000) / sample.timescale)),
    duration: Math.max(1, Math.round((sample.duration * 1_000_000) / sample.timescale)),
    data,
  }
}

function demuxIsoBmff(data: ArrayBuffer): DemuxedVideo | null {
  Log.setLogLevel(() => {})

  const file = createFile(true)
  let info: Movie | null = null
  let failed = false

  file.onError = () => {
    failed = true
  }
  file.onReady = movie => {
    info = movie
  }

  file.appendBuffer(MP4BoxBuffer.fromArrayBuffer(data, 0))
  file.flush()

  if (failed || !info) return null

  const movie: Movie = info
  const track = movie.videoTracks[0]
  if (!track || !track.codec || track.timescale <= 0) return null

  const codedWidth = Math.round(track.video?.width || track.track_width)
  const codedHeight = Math.round(track.video?.height || track.track_height)
  if (!Number.isFinite(codedWidth) || !Number.isFinite(codedHeight) || codedWidth <= 0 || codedHeight <= 0) {
    return null
  }

  const extracted: EncodedSample[] = []

  file.setExtractionOptions(track.id, undefined, {
    nbSamples: Math.max(track.nb_samples, 1),
  })
  file.onSamples = (_id, _user, samples) => {
    for (const sample of samples) {
      const encoded = copyEncodedSample(sample)
      if (encoded) extracted.push(encoded)
    }
    const last = samples[samples.length - 1]
    if (last) file.releaseUsedSamples(track.id, last.number)
  }
  file.start()

  let guard = 0
  while (track.nb_samples > 0 && extracted.length < track.nb_samples && guard < 10_000) {
    const before = extracted.length
    file.start()
    if (extracted.length === before) break
    guard += 1
  }

  if (failed || extracted.length === 0) return null

  const firstKey = extracted.findIndex(sample => sample.type === 'key')
  if (firstKey < 0) return null
  const samples = firstKey === 0 ? extracted : extracted.slice(firstKey)

  const description = codecDescription(file, track.id)
  const config: VideoDecoderConfig = {
    codec: track.codec,
    codedWidth,
    codedHeight,
  }
  if (description && description.byteLength > 0) {
    config.description = description
  }

  return {
    config,
    rotation: rotationFromMatrix(track.matrix),
    timelineOffsetUs: timelineOffsetUs(track),
    samples,
  }
}

function drawRotatedFrame(
  ctx: CanvasRenderingContext2D,
  frame: VideoFrame,
  cols: number,
  rows: number,
  rotation: FrameRotation,
): void {
  ctx.save()
  ctx.setTransform(1, 0, 0, 1, 0, 0)
  ctx.clearRect(0, 0, cols, rows)

  switch (rotation) {
    case 0:
      ctx.drawImage(frame, 0, 0, cols, rows)
      break
    case 90:
      ctx.translate(cols, 0)
      ctx.rotate(Math.PI / 2)
      ctx.drawImage(frame, 0, 0, rows, cols)
      break
    case 180:
      ctx.translate(cols, rows)
      ctx.rotate(Math.PI)
      ctx.drawImage(frame, 0, 0, cols, rows)
      break
    case 270:
      ctx.translate(0, rows)
      ctx.rotate(-Math.PI / 2)
      ctx.drawImage(frame, 0, 0, rows, cols)
      break
    default: {
      const unreachable: never = rotation
      throw new Error(`Unsupported frame rotation: ${String(unreachable)}`)
    }
  }

  ctx.restore()
}

function closerFrame(
  held: VideoFrame | null,
  upcoming: VideoFrame | null,
  targetUs: number,
): VideoFrame | null {
  if (!held) return upcoming
  if (!upcoming) return held
  const heldDelta = Math.abs(held.timestamp - targetUs)
  const upcomingDelta = Math.abs(upcoming.timestamp - targetUs)
  return heldDelta <= upcomingDelta ? held : upcoming
}

class DecodedFramePump {
  private readonly pending: VideoFrame[] = []
  private readonly waiting: Array<() => void> = []
  private readonly decoder: VideoDecoder
  private finished = false
  private stopped = false
  private failure: Error | null = null

  constructor(
    private readonly samples: EncodedSample[],
    private readonly shouldAbort: () => boolean,
  ) {
    this.decoder = new VideoDecoder({
      output: frame => {
        this.pending.push(frame)
        this.wake()
      },
      error: error => {
        const message = error instanceof Error ? error.message : 'VideoDecoder error'
        this.fail(error instanceof Error ? error : new Error(message))
      },
    })
    this.decoder.ondequeue = () => this.wake()
  }

  start(config: VideoDecoderConfig): void {
    this.decoder.configure(config)
    void this.feed()
  }

  close(): void {
    this.stopped = true
    this.finished = true
    for (const frame of this.pending) frame.close()
    this.pending.length = 0
    this.wake()
    if (this.decoder.state !== 'closed') {
      try {
        this.decoder.close()
      } catch {
        // The decoder can already be closed after a fatal error.
      }
    }
  }

  async nextFrame(): Promise<VideoFrame | null> {
    while (this.pending.length === 0 && !this.finished && !this.failure) {
      const woke = await this.waitWithTimeout()
      if (!woke && this.pending.length === 0 && !this.finished && !this.failure) {
        this.fail(new Error('WebCodecs frame decode timed out'))
      }
    }

    if (this.failure && this.pending.length === 0) throw this.failure

    const frame = this.pending.shift() ?? null
    this.wake()
    if (!frame && this.failure) throw this.failure
    return frame
  }

  private fail(error: Error): void {
    if (this.failure || this.stopped) return
    this.failure = error
    this.finished = true
    this.wake()
  }

  private wake(): void {
    const waiters = this.waiting.splice(0)
    for (const waiter of waiters) waiter()
  }

  private wait(): Promise<void> {
    return new Promise(resolve => {
      this.waiting.push(resolve)
    })
  }

  private waitWithTimeout(): Promise<boolean> {
    return new Promise(resolve => {
      let settled = false
      const finish = (woke: boolean) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve(woke)
      }
      const timer = setTimeout(() => finish(false), DECODE_TIMEOUT_MS)
      this.waiting.push(() => finish(true))
    })
  }

  private async feed(): Promise<void> {
    try {
      for (const sample of this.samples) {
        if (this.stopped || this.failure || this.decoder.state !== 'configured') return
        if (this.shouldAbort()) {
          this.fail(new Error('Export cancelled'))
          return
        }

        while (
          !this.stopped &&
          !this.failure &&
          (this.pending.length >= MAX_PENDING_FRAMES || this.decoder.decodeQueueSize > MAX_DECODE_QUEUE)
        ) {
          await this.wait()
        }

        if (this.stopped || this.failure || this.decoder.state !== 'configured') return

        const { type, timestamp, duration, data } = sample
        sample.data = EMPTY_SAMPLE
        this.decoder.decode(new EncodedVideoChunk({ type, timestamp, duration, data }))
      }

      if (this.stopped || this.failure || this.decoder.state !== 'configured') return
      await this.decoder.flush()
      this.finished = true
      this.wake()
    } catch (error) {
      if (this.stopped) return
      this.fail(error instanceof Error ? error : new Error('Failed to decode video frames'))
    }
  }
}

class WebCodecsFrameDecoder implements WebCodecsFrameSource {
  private readonly pump: DecodedFramePump
  private held: VideoFrame | null = null
  private upcoming: VideoFrame | null = null
  private primed = false
  private closed = false

  constructor(
    private readonly fps: number,
    private readonly rotation: FrameRotation,
    private readonly timelineOffsetUs: number,
    samples: EncodedSample[],
    shouldAbort: () => boolean,
  ) {
    this.pump = new DecodedFramePump(samples, shouldAbort)
  }

  start(config: VideoDecoderConfig): void {
    this.pump.start(config)
  }

  async paintFrame(
    ctx: CanvasRenderingContext2D,
    cols: number,
    rows: number,
    frameIndex: number,
  ): Promise<boolean> {
    if (this.closed) return false

    if (!this.primed) {
      this.upcoming = await this.pump.nextFrame()
      this.primed = true
    }

    const targetUs = Math.round((frameIndex / this.fps) * 1_000_000) + this.timelineOffsetUs

    while (this.upcoming && this.upcoming.timestamp < targetUs) {
      this.held?.close()
      this.held = this.upcoming
      this.upcoming = await this.pump.nextFrame()
    }

    const chosen = closerFrame(this.held, this.upcoming, targetUs)
    if (!chosen) return false

    drawRotatedFrame(ctx, chosen, cols, rows, this.rotation)

    if (chosen === this.upcoming) {
      this.held?.close()
      this.held = this.upcoming
      this.upcoming = await this.pump.nextFrame()
    }

    return true
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    this.held?.close()
    this.upcoming?.close()
    this.held = null
    this.upcoming = null
    this.pump.close()
  }
}

/**
 * Opens an ISO-BMFF file (MP4/MOV) and decodes it with WebCodecs.
 * Returns null when VideoDecoder is missing or the file cannot be decoded,
 * so the caller can keep seeking the DOM video element.
 */
export async function openWebCodecsFrameSource(
  source: Blob,
  fps: number,
  shouldAbort: () => boolean,
): Promise<WebCodecsFrameSource | null> {
  if (!isVideoDecoderSupported() || !Number.isFinite(fps) || fps <= 0 || source.size <= 0) {
    return null
  }

  if (shouldAbort()) throw new Error('Export cancelled')

  const header = new Uint8Array(await source.slice(0, 12).arrayBuffer())
  if (!isIsoBmff(header)) return null

  if (shouldAbort()) throw new Error('Export cancelled')

  let demuxed: DemuxedVideo | null = null
  try {
    demuxed = demuxIsoBmff(await source.arrayBuffer())
  } catch (error) {
    console.warn('WebCodecs demux failed; using video seeking instead.', error)
    return null
  }

  if (!demuxed) {
    console.warn('WebCodecs demux produced no video samples; using video seeking instead.')
    return null
  }

  if (shouldAbort()) throw new Error('Export cancelled')

  let supported: VideoDecoderSupport
  try {
    supported = await VideoDecoder.isConfigSupported(demuxed.config)
  } catch (error) {
    console.warn('WebCodecs decoder configuration failed; using video seeking instead.', error)
    return null
  }

  if (!supported.supported) {
    console.warn(
      `WebCodecs cannot decode ${demuxed.config.codec}; using video seeking instead.`,
    )
    return null
  }

  const decoder = new WebCodecsFrameDecoder(
    fps,
    demuxed.rotation,
    demuxed.timelineOffsetUs,
    demuxed.samples,
    shouldAbort,
  )
  try {
    decoder.start(supported.config ?? demuxed.config)
  } catch (error) {
    decoder.close()
    console.warn('WebCodecs decoder configuration failed; using video seeking instead.', error)
    return null
  }

  return decoder
}
