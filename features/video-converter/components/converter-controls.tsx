'use client'

import { Slider } from '@/components/ui/slider'
import { cn } from '@/lib/utils'
import type { AsciiColorMode, AsciiConverterConfig, AsciiRampType, ConverterState } from '../types'
import { ASCII_RAMP_PRESETS } from '../utils/ascii-mapper'
import { VideoTimeline } from './video-timeline'

interface ConverterControlsProps {
  config: AsciiConverterConfig
  state: ConverterState
  onConfigChange: (patch: Partial<AsciiConverterConfig>) => void
  onPlay: () => void
  onPause: () => void
  onSeek: (time: number) => void
  onReset: () => void
  disabled?: boolean
}

const COLOR_MODES: { value: AsciiColorMode; label: string }[] = [
  { value: 'phosphor', label: 'PHOSPHOR' },
  { value: 'white', label: 'WHITE' },
  { value: 'amber', label: 'AMBER' },
]

const RAMP_TYPES: { value: AsciiRampType; label: string }[] = [
  { value: 'dense', label: 'DENSE' },
  { value: 'standard', label: 'STANDARD' },
  { value: 'blocks', label: 'BLOCKS' },
  { value: 'binary', label: 'BINARY' },
  { value: 'matrix', label: 'MATRIX' },
  { value: 'custom', label: 'CUSTOM' },
]

function ControlRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-xs text-muted-foreground tracking-widest uppercase">{label}</span>
      {children}
    </div>
  )
}

function TerminalButton({
  onClick,
  disabled,
  active,
  children,
  className,
}: {
  onClick: () => void
  disabled?: boolean
  active?: boolean
  children: React.ReactNode
  className?: string
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={cn(
        'font-mono text-xs px-3 py-1.5 border rounded-sm transition-all',
        'focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring',
        'disabled:opacity-30 disabled:cursor-not-allowed',
        active
          ? 'border-phosphor text-phosphor bg-phosphor/10 btn-glow'
          : 'border-terminal-border text-muted-foreground hover:border-phosphor-dim hover:text-phosphor-dim',
        className,
      )}
    >
      {children}
    </button>
  )
}

export function ConverterControls({
  config,
  state,
  onConfigChange,
  onPlay,
  onPause,
  onSeek,
  onReset,
  disabled = false,
}: ConverterControlsProps) {
  const isPlaying = state.status === 'playing'
  const isActive = state.status === 'playing' || state.status === 'paused'

  return (
    <aside className="flex flex-col gap-5 w-full">
      {/* Playback */}
      <div className="flex flex-col gap-2">
        <span className="text-xs text-muted-foreground tracking-widest uppercase">Playback</span>
        <div className="flex gap-2 flex-wrap">
          <TerminalButton
            onClick={isPlaying ? onPause : onPlay}
            disabled={!isActive || disabled}
            active={isPlaying}
          >
            {isPlaying ? '[ PAUSE ]' : '[ PLAY  ]'}
          </TerminalButton>
          <TerminalButton onClick={onReset} disabled={state.status === 'idle' || disabled}>
            [ RESET ]
          </TerminalButton>
        </div>
        {isActive && (
          <VideoTimeline
            currentTime={state.currentTime}
            duration={state.duration}
            playing={isPlaying}
            onSeek={onSeek}
            onPlay={onPlay}
            onPause={onPause}
            disabled={disabled}
          />
        )}
      </div>

      {/* Resolution */}
      <ControlRow label={`Resolution — ${config.cols} cols`}>
        <Slider
          min={40}
          max={240}
          step={4}
          value={[config.cols]}
          onValueChange={([v]) => onConfigChange({ cols: v })}
          aria-label="Character columns"
          disabled={disabled}
        />
        <div className="flex justify-between text-xs text-muted-foreground">
          <span>40</span>
          <span>240</span>
        </div>
      </ControlRow>

      {/* Contrast */}
      <ControlRow label={`Contrast — ${config.contrast.toFixed(1)}x`}>
        <Slider
          min={0.5}
          max={3}
          step={0.1}
          value={[config.contrast]}
          onValueChange={([v]) => onConfigChange({ contrast: v })}
          aria-label="Contrast"
          disabled={disabled}
        />
        <div className="flex justify-between text-xs text-muted-foreground">
          <span>0.5</span>
          <span>3.0</span>
        </div>
      </ControlRow>

      {/* Brightness */}
      <ControlRow label={`Brightness — ${config.brightness > 0 ? '+' : ''}${config.brightness}`}>
        <Slider
          min={-80}
          max={80}
          step={4}
          value={[config.brightness]}
          onValueChange={([v]) => onConfigChange({ brightness: v })}
          aria-label="Brightness"
          disabled={disabled}
        />
        <div className="flex justify-between text-xs text-muted-foreground">
          <span>-80</span>
          <span>+80</span>
        </div>
      </ControlRow>

      {/* Character ramp */}
      <ControlRow label="Character set">
        <div className="flex gap-1.5 flex-wrap" role="group" aria-label="ASCII character set">
          {RAMP_TYPES.map(({ value, label }) => (
            <TerminalButton
              key={value}
              onClick={() => onConfigChange({ rampType: value })}
              active={config.rampType === value}
              disabled={disabled}
              className="px-2"
            >
              {label}
            </TerminalButton>
          ))}
        </div>
        {config.rampType === 'custom' ? (
          <div className="flex flex-col gap-1">
            <input
              type="text"
              value={config.customRamp}
              onChange={(event) => onConfigChange({ customRamp: event.target.value })}
              maxLength={128}
              spellCheck={false}
              autoCapitalize="off"
              autoCorrect="off"
              disabled={disabled}
              aria-label="Custom ASCII characters, dark to bright"
              placeholder={ASCII_RAMP_PRESETS.standard}
              className={cn(
                'w-full font-mono text-xs px-2 py-1.5 rounded-sm',
                'bg-terminal-surface border border-terminal-border text-phosphor',
                'placeholder:text-muted-foreground',
                'focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring',
                'disabled:opacity-30 disabled:cursor-not-allowed',
              )}
            />
            <span className="text-[10px] text-muted-foreground tracking-widest uppercase">
              {config.customRamp.length > 0 ? 'Dark → bright' : 'Empty uses dense'}
            </span>
          </div>
        ) : (
          <p className="font-mono text-[11px] leading-relaxed text-phosphor-dim break-all rounded-sm border border-terminal-border bg-terminal-surface px-2 py-1.5">
            {ASCII_RAMP_PRESETS[config.rampType]}
          </p>
        )}
      </ControlRow>

      {/* Color mode */}
      <ControlRow label="Color mode">
        <div className="flex gap-2 flex-wrap">
          {COLOR_MODES.map(({ value, label }) => (
            <TerminalButton
              key={value}
              onClick={() => onConfigChange({ colorMode: value })}
              active={config.colorMode === value}
              disabled={disabled}
            >
              {label}
            </TerminalButton>
          ))}
        </div>
      </ControlRow>

      {/* Invert */}
      <ControlRow label="Invert">
        <TerminalButton
          onClick={() => onConfigChange({ invert: !config.invert })}
          active={config.invert}
          disabled={disabled}
        >
          {config.invert ? '[ ON  ]' : '[ OFF ]'}
        </TerminalButton>
      </ControlRow>

      {/* Stats */}
      <div className="mt-auto pt-4 border-t border-terminal-border flex flex-col gap-1">
        <p className="text-xs text-muted-foreground tracking-widest uppercase">Stats</p>
        <div className="font-mono text-xs text-phosphor-dim space-y-0.5">
          <p>
            STATUS{' '}
            <span
              className={cn(
                state.status === 'playing' ? 'text-phosphor' : 'text-muted-foreground',
              )}
            >
              {state.status.toUpperCase()}
            </span>
          </p>
          <p>
            FPS{' '}
            <span className={state.status === 'playing' ? 'text-phosphor' : 'text-muted-foreground'}>
              {state.fps}
            </span>
          </p>
          <p>
            FRAMES{' '}
            <span className="text-muted-foreground">{state.frameCount.toLocaleString()}</span>
          </p>
        </div>
      </div>
    </aside>
  )
}
