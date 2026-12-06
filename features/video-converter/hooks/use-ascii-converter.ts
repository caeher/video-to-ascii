'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import type { AsciiConverterConfig, ConverterState } from '../types'
import { ASCII_RAMP_PRESETS, pixelsToAscii, resolveAsciiRamp } from '../utils/ascii-mapper'
import { getAsciiGridSize } from '../utils/grid-dimensions'

const DEFAULT_CONFIG: AsciiConverterConfig = {
  cols: 120,
  contrast: 1.2,
  brightness: 0,
  colorMode: 'phosphor',
  invert: false,
  rampType: 'dense',
  customRamp: ASCII_RAMP_PRESETS.standard,
}

const IDLE_STATE: ConverterState = {
  status: 'idle',
  fps: 0,
  frameCount: 0,
  currentTime: 0,
  duration: 0,
}

interface UseAsciiConverterReturn {
  state: ConverterState
  asciiLines: string[]
  videoRef: React.RefObject<HTMLVideoElement | null>
  canvasRef: React.RefObject<HTMLCanvasElement | null>
  sourceFileRef: React.RefObject<File | null>
  sourceFileName: string
  config: AsciiConverterConfig
  setConfig: React.Dispatch<React.SetStateAction<AsciiConverterConfig>>
  loadFile: (file: File) => void
  play: () => void
  pause: () => void
  seek: (time: number) => void
  reset: () => void
  setIsExporting: (value: boolean) => void
}

export function useAsciiConverter(): UseAsciiConverterReturn {
  const videoRef = useRef<HTMLVideoElement>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const sourceFileRef = useRef<File | null>(null)
  const rafRef = useRef<number | null>(null)
  const fpsTimestampRef = useRef<number>(0)
  const frameCountRef = useRef<number>(0)
  const fpsCounterRef = useRef<number>(0)
  const isExportingRef = useRef(false)

  const [config, setConfig] = useState<AsciiConverterConfig>(DEFAULT_CONFIG)
  const [asciiLines, setAsciiLines] = useState<string[]>([])
  const [sourceFileName, setSourceFileName] = useState('')
  const [state, setState] = useState<ConverterState>(IDLE_STATE)

  const setIsExporting = useCallback((value: boolean) => {
    isExportingRef.current = value
    if (value) return

    const video = videoRef.current
    if (!video) return
    const duration = Number.isFinite(video.duration) ? video.duration : 0
    const currentTime = Number.isFinite(video.currentTime) ? video.currentTime : 0
    setState(prev => ({ ...prev, currentTime, duration }))
  }, [])

  // Create an offscreen canvas once
  useEffect(() => {
    canvasRef.current = document.createElement('canvas')
  }, [])

  const renderAsciiFrame = useCallback(() => {
    const video = videoRef.current
    const canvas = canvasRef.current
    if (!video || !canvas || video.readyState < 2 || isExportingRef.current) return false
    if (!video.videoWidth || !video.videoHeight) return false

    const { cols, rows } = getAsciiGridSize(video.videoWidth, video.videoHeight, config.cols)

    canvas.width = cols
    canvas.height = rows

    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    if (!ctx) return false

    ctx.drawImage(video, 0, 0, cols, rows)
    const imageData = ctx.getImageData(0, 0, cols, rows)

    const lines = pixelsToAscii(
      imageData.data,
      cols,
      rows,
      config.contrast,
      config.brightness,
      config.invert,
      resolveAsciiRamp(config.rampType, config.customRamp),
    )
    setAsciiLines(lines)
    return true
  }, [config])

  const processFrame = useCallback(() => {
    const video = videoRef.current
    if (!video || video.paused || video.ended || isExportingRef.current) return

    const drew = renderAsciiFrame()

    if (drew) {
      frameCountRef.current += 1
      fpsCounterRef.current += 1
      const now = performance.now()
      if (now - fpsTimestampRef.current >= 1000) {
        setState(prev => ({
          ...prev,
          fps: fpsCounterRef.current,
          frameCount: frameCountRef.current,
        }))
        fpsCounterRef.current = 0
        fpsTimestampRef.current = now
      }
    }

    rafRef.current = requestAnimationFrame(processFrame)
  }, [renderAsciiFrame])

  const startLoop = useCallback(() => {
    if (rafRef.current) cancelAnimationFrame(rafRef.current)
    fpsTimestampRef.current = performance.now()
    rafRef.current = requestAnimationFrame(processFrame)
  }, [processFrame])

  const stopLoop = useCallback(() => {
    if (rafRef.current) {
      cancelAnimationFrame(rafRef.current)
      rafRef.current = null
    }
  }, [])

  const loadFile = useCallback((file: File) => {
    const video = videoRef.current
    if (!video) return

    sourceFileRef.current = file
    stopLoop()
    setState({ ...IDLE_STATE, status: 'loading' })
    frameCountRef.current = 0
    fpsCounterRef.current = 0
    setSourceFileName(file.name)

    const url = URL.createObjectURL(file)
    video.src = url

    video.onloadedmetadata = () => {
      const duration = Number.isFinite(video.duration) ? video.duration : 0
      setState(prev => ({ ...prev, status: 'playing', duration, currentTime: 0 }))
      video.play().catch(() => {
        setState(prev => ({ ...prev, status: 'error', errorMessage: 'Playback blocked by browser.' }))
      })
    }

    video.onerror = () => {
      setState(prev => ({ ...prev, status: 'error', errorMessage: 'Failed to load video.' }))
    }

    return () => URL.revokeObjectURL(url)
  }, [stopLoop])

  const play = useCallback(() => {
    videoRef.current?.play()
    setState(prev => ({ ...prev, status: 'playing' }))
  }, [])

  const pause = useCallback(() => {
    videoRef.current?.pause()
    setState(prev => ({ ...prev, status: 'paused' }))
    stopLoop()
  }, [stopLoop])

  const seek = useCallback((time: number) => {
    const video = videoRef.current
    if (!video || isExportingRef.current) return

    const duration = video.duration
    if (!Number.isFinite(duration) || duration <= 0) return

    const next = Math.min(Math.max(time, 0), duration)
    setState(prev => ({ ...prev, currentTime: next, duration }))

    if (Math.abs(video.currentTime - next) < 0.001) {
      if (video.paused || video.ended) renderAsciiFrame()
      return
    }

    video.currentTime = next
  }, [renderAsciiFrame])

  const reset = useCallback(() => {
    stopLoop()
    sourceFileRef.current = null
    if (videoRef.current) {
      videoRef.current.pause()
      videoRef.current.src = ''
    }
    setAsciiLines([])
    frameCountRef.current = 0
    fpsCounterRef.current = 0
    setSourceFileName('')
    setState(IDLE_STATE)
  }, [stopLoop])

  // Wire up video events to start/stop RAF loop
  useEffect(() => {
    const video = videoRef.current
    if (!video) return

    const syncPlaybackPosition = () => {
      if (isExportingRef.current) return
      const duration = Number.isFinite(video.duration) ? video.duration : 0
      const currentTime = Number.isFinite(video.currentTime) ? video.currentTime : 0
      setState(prev => {
        if (prev.currentTime === currentTime && prev.duration === duration) return prev
        return { ...prev, currentTime, duration }
      })
    }

    const onPlay = () => startLoop()
    const onPause = () => stopLoop()
    const onEnded = () => {
      stopLoop()
      setState(prev => ({ ...prev, status: 'paused' }))
      syncPlaybackPosition()
    }
    const onSeeked = () => {
      if (isExportingRef.current) return
      syncPlaybackPosition()
      renderAsciiFrame()
    }

    video.addEventListener('play', onPlay)
    video.addEventListener('pause', onPause)
    video.addEventListener('ended', onEnded)
    video.addEventListener('seeked', onSeeked)
    video.addEventListener('timeupdate', syncPlaybackPosition)
    video.addEventListener('durationchange', syncPlaybackPosition)
    syncPlaybackPosition()

    return () => {
      video.removeEventListener('play', onPlay)
      video.removeEventListener('pause', onPause)
      video.removeEventListener('ended', onEnded)
      video.removeEventListener('seeked', onSeeked)
      video.removeEventListener('timeupdate', syncPlaybackPosition)
      video.removeEventListener('durationchange', syncPlaybackPosition)
    }
  }, [startLoop, stopLoop, renderAsciiFrame])

  // Restart loop when config changes while playing
  useEffect(() => {
    const video = videoRef.current
    if (video && !video.paused && state.status === 'playing') {
      startLoop()
    }
  }, [config, startLoop, state.status])

  // Redraw the held frame when appearance settings change while paused
  useEffect(() => {
    if (state.status !== 'paused') return
    renderAsciiFrame()
  }, [config, renderAsciiFrame, state.status])

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      stopLoop()
      if (videoRef.current?.src) URL.revokeObjectURL(videoRef.current.src)
    }
  }, [stopLoop])

  return {
    state,
    asciiLines,
    videoRef,
    canvasRef,
    sourceFileRef,
    sourceFileName,
    config,
    setConfig,
    loadFile,
    play,
    pause,
    seek,
    reset,
    setIsExporting,
  }
}
