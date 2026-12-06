'use client'

import { useState, type RefObject } from 'react'
import { cn } from '@/lib/utils'

interface SourcePreviewProps {
  videoRef: RefObject<HTMLVideoElement | null>
  visible: boolean
}

export function SourcePreview({ videoRef, visible }: SourcePreviewProps) {
  const [expanded, setExpanded] = useState(true)
  const showPanel = visible && expanded

  return (
    <div className={cn(visible && 'mb-5 flex flex-col gap-2 border-b border-terminal-border pb-5')}>
      {visible && (
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs tracking-widest text-muted-foreground uppercase">
            Source preview
          </span>
          <button
            type="button"
            onClick={() => setExpanded(open => !open)}
            aria-expanded={expanded}
            aria-controls="source-preview-panel"
            className={cn(
              'rounded-sm border px-2 py-1 font-mono text-xs transition-all',
              'focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring',
              'border-terminal-border text-muted-foreground hover:border-phosphor-dim hover:text-phosphor-dim',
            )}
          >
            {expanded ? '[ HIDE ]' : '[ SHOW ]'}
          </button>
        </div>
      )}

      {/* Stay mounted when collapsed. sr-only avoids display:none so frames keep decoding. */}
      <div id="source-preview-panel" className={cn(!showPanel && 'sr-only')}>
        <div
          className={cn(
            showPanel && 'overflow-hidden rounded-sm border border-terminal-border bg-terminal border-glow',
          )}
        >
          {/* eslint-disable-next-line jsx-a11y/media-has-caption */}
          <video
            ref={videoRef}
            loop
            muted
            playsInline
            className={cn(
              showPanel ? 'block max-h-40 w-full bg-black object-contain' : 'sr-only',
            )}
            aria-hidden={!showPanel}
            aria-label={showPanel ? 'Source video preview' : undefined}
          />
        </div>
        {showPanel && (
          <p className="mt-1.5 font-mono text-[10px] tracking-widest text-muted-foreground">
            MUTED · SYNCED
          </p>
        )}
      </div>
    </div>
  )
}
