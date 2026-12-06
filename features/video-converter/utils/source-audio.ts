const ISO_CONTAINERS = new Set(['moov', 'trak', 'mdia'])
const ISO_TOP_LEVEL = new Set([
  'ftyp',
  'styp',
  'moov',
  'mdat',
  'free',
  'skip',
  'wide',
  'udta',
  'uuid',
  'pnot',
  'meta',
])

/**
 * Codec IDs that appear as ASCII in WebM, Matroska, and Ogg headers.
 * Long enough that a hit inside compressed media is not a practical risk.
 */
const AUDIO_CODEC_MARKERS = [
  'A_AAC',
  'A_AC3',
  'A_ALAC',
  'A_DTS',
  'A_EAC3',
  'A_FLAC',
  'A_MPEG',
  'A_MPC',
  'A_MS/ACM',
  'A_OPUS',
  'A_PCM',
  'A_QUICKTIME',
  'A_REAL',
  'A_TRUEHD',
  'A_TTA1',
  'A_VORBIS',
  'A_WAVPACK4',
  'OpusHead',
  'OpusTags',
  'Speex',
  'vorbis',
] as const

type MediaContainer = 'iso-bmff' | 'ebml' | 'ogg' | 'unknown'

function readU32(data: Uint8Array, offset: number): number {
  return (
    data[offset]! * 16777216 +
    data[offset + 1]! * 65536 +
    data[offset + 2]! * 256 +
    data[offset + 3]!
  )
}

function readU64(data: Uint8Array, offset: number): number {
  return readU32(data, offset) * 0x100000000 + readU32(data, offset + 4)
}

function fourcc(data: Uint8Array, offset: number): string {
  return String.fromCharCode(
    data[offset] ?? 0,
    data[offset + 1] ?? 0,
    data[offset + 2] ?? 0,
    data[offset + 3] ?? 0,
  )
}

function looksLikeIsoBmff(data: Uint8Array): boolean {
  if (data.length < 8) return false
  return ISO_TOP_LEVEL.has(fourcc(data, 4))
}

function looksLikeEbml(data: Uint8Array): boolean {
  return data.length >= 4 && data[0] === 0x1a && data[1] === 0x45 && data[2] === 0xdf && data[3] === 0xa3
}

function looksLikeOgg(data: Uint8Array): boolean {
  return data.length >= 4 && fourcc(data, 0) === 'OggS'
}

function containerOf(data: Uint8Array): MediaContainer {
  if (looksLikeIsoBmff(data)) return 'iso-bmff'
  if (looksLikeEbml(data)) return 'ebml'
  if (looksLikeOgg(data)) return 'ogg'
  return 'unknown'
}

/**
 * ISO BMFF stores the handler 8 bytes into the hdlr payload.
 * Classic QuickTime stores the component subtype 4 bytes in.
 */
function hdlrIsAudio(data: Uint8Array, contentStart: number, contentEnd: number): boolean {
  if (contentStart + 8 <= contentEnd && fourcc(data, contentStart + 4) === 'soun') return true
  if (contentStart + 12 <= contentEnd && fourcc(data, contentStart + 8) === 'soun') return true
  return false
}

function walkIsoBoxes(data: Uint8Array, start: number, end: number, depth: number): boolean {
  if (depth > 8) return false

  let offset = start
  while (offset + 8 <= end) {
    const size32 = readU32(data, offset)
    const type = fourcc(data, offset + 4)
    let header = 8
    let size = size32

    if (size32 === 1) {
      if (offset + 16 > end) return false
      size = readU64(data, offset + 8)
      header = 16
    } else if (size32 === 0) {
      size = end - offset
    }

    if (!Number.isFinite(size) || size < header) return false
    const boxEnd = offset + size
    if (boxEnd > end) return false

    const contentStart = offset + header
    if (type === 'hdlr' && hdlrIsAudio(data, contentStart, boxEnd)) return true
    if (ISO_CONTAINERS.has(type) && walkIsoBoxes(data, contentStart, boxEnd, depth + 1)) {
      return true
    }

    offset = boxEnd
  }

  return false
}

function hasAudioCodecMarker(data: Uint8Array): boolean {
  const markers = AUDIO_CODEC_MARKERS.map(marker =>
    Array.from(marker, char => char.charCodeAt(0)),
  )

  for (let i = 0; i < data.length; i++) {
    const byte = data[i]
    for (const marker of markers) {
      if (byte !== marker[0] || i + marker.length > data.length) continue

      let matched = true
      for (let j = 1; j < marker.length; j++) {
        if (data[i + j] !== marker[j]) {
          matched = false
          break
        }
      }
      if (matched) return true
    }
  }

  return false
}

/**
 * True when the uploaded media contains an audio track.
 * ISO BMFF is walked by box size so sample data is never scanned.
 * A failed ffmpeg probe is intentionally avoided: a non-zero exit aborts
 * the wasm runtime and would drop the frames already streamed to it.
 */
export function sourceHasAudioTrack(data: Uint8Array): boolean {
  const container = containerOf(data)
  switch (container) {
    case 'iso-bmff':
      return walkIsoBoxes(data, 0, data.length, 0)
    case 'ebml':
    case 'ogg':
    case 'unknown':
      return hasAudioCodecMarker(data)
    default: {
      const unreachable: never = container
      return unreachable
    }
  }
}
