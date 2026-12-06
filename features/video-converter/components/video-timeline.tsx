'use client'

import { useRef, useState } from 'react'
import { Slider } from '@/components/ui/slider'
import { cn } from '@/lib/utils'

interface VideoTimelineProps {
  currentTime: number
  duration: number
  playing: boolean
  onSeek: (time: number) => void
  onPlay: () => void
  onPause: () => void
  disabled?: boolean
}

function formatClock(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '00:00'

  const total = Math.floor(seconds)
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const secs = total % 60
  const mm = String(minutes).padStart(2, '0')
  const ss = String(secs).padStart(2, '0')

  if (hours > 0) {
    return `${hours}:${mm}:${ss}`
  }

  return `${mm}:${ss}`
}

export function VideoTimeline({
  currentTime,
  duration,
  playing,
  onSeek,
  onPlay,
  onPause,
  disabled = false,
}: VideoTimelineProps) {
  const [scrubTime, setScrubTime] = useState<number | null>(null)
  const resumeAfterScrubRef = useRef(false)
  const safeDuration = Number.isFinite(duration) && duration > 0 ? duration : 0
  const liveTime = Math.min(
    Math.max(Number.isFinite(currentTime) ? currentTime : 0, 0),
    safeDuration || 0,
  )
  const shown = scrubTime === null ? liveTime : Math.min(Math.max(scrubTime, 0), safeDuration || 0)
  const sliderDisabled = disabled || safeDuration <= 0

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs text-muted-foreground tracking-widest uppercase">Timeline</span>
        <p className="font-mono text-xs text-muted-foreground tabular-nums" aria-live="off">
          <span className={cn(sliderDisabled ? 'text-muted-foreground' : 'text-phosphor-dim')}>
            {formatClock(shown)}
          </span>
          {' / '}
          {formatClock(safeDuration)}
        </p>
      </div>
      <Slider
        min={0}
        max={safeDuration > 0 ? safeDuration : 1}
        step={0.01}
        value={[safeDuration > 0 ? shown : 0]}
        onValueChange={([value]) => {
          if (value === undefined || sliderDisabled) return
          if (scrubTime === null && playing) {
            resumeAfterScrubRef.current = true
            onPause()
          }
          setScrubTime(value)
          onSeek(value)
        }}
        onValueCommit={([value]) => {
          setScrubTime(null)
          if (value !== undefined && !sliderDisabled) onSeek(value)
          if (!resumeAfterScrubRef.current) return
          resumeAfterScrubRef.current = false
          onPlay()
        }}
        disabled={sliderDisabled}
        aria-label="Video timeline"
        aria-valuetext={`${formatClock(shown)} / ${formatClock(safeDuration)}`}
        trackClassName="h-1"
        className="py-2"
      />
    </div>
  )
}
