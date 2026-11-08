import { useEffect, useRef, useState } from "react"

import { MaterialViewer } from "@/components/material-viewer"
import { Badge } from "@/components/ui/badge"
import {
  formatMaterialSize,
  materialPreviewPlaceholder,
  materialTypeLabel,
  type MaterialFile,
} from "@/lib/materials"

const MARQUEE_DELAY_MS = 400
const MARQUEE_RETURN_MS = 160
const MARQUEE_MIN_MS = 1200
const MARQUEE_MAX_MS = 6000
const MARQUEE_PIXELS_PER_SECOND = 40

type MarqueeStatus = "idle" | "pending" | "running"

type MarqueeState = {
  status: MarqueeStatus
  offset: number
  duration: number
}

const idleMarquee: MarqueeState = {
  status: "idle",
  offset: 0,
  duration: MARQUEE_RETURN_MS,
}

function marqueeDuration(distance: number): number {
  const sustained = Math.round((distance / MARQUEE_PIXELS_PER_SECOND) * 1000)
  return Math.min(MARQUEE_MAX_MS, Math.max(MARQUEE_MIN_MS, sustained))
}

function prefersReducedMotion(): boolean {
  if (typeof window.matchMedia !== "function") {
    return false
  }
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches
}

type MaterialCardProps = {
  file: MaterialFile
  sessionId: string
  onRemove: (fileId: string) => void
}

export function MaterialCard({ file, sessionId, onRemove }: MaterialCardProps) {
  const hasPreview = file.has_preview === true
  const [previewUrl, setPreviewUrl] = useState<string | null>(null)
  const [previewFailed, setPreviewFailed] = useState(false)
  const [previewOpen, setPreviewOpen] = useState(false)
  const [marquee, setMarquee] = useState<MarqueeState>(idleMarquee)
  const openButtonRef = useRef<HTMLButtonElement | null>(null)
  const nameRef = useRef<HTMLDivElement | null>(null)
  const marqueeDelayRef = useRef<number | null>(null)

  useEffect(() => {
    return () => {
      if (marqueeDelayRef.current !== null) {
        window.clearTimeout(marqueeDelayRef.current)
      }
    }
  }, [])

  function clearMarqueeDelay() {
    if (marqueeDelayRef.current !== null) {
      window.clearTimeout(marqueeDelayRef.current)
      marqueeDelayRef.current = null
    }
  }

  function handleNameEnter() {
    const frame = nameRef.current
    if (frame === null || prefersReducedMotion()) {
      return
    }
    const distance = frame.scrollWidth - frame.clientWidth
    if (distance <= 0) {
      return
    }
    clearMarqueeDelay()
    setMarquee({ status: "pending", offset: 0, duration: 0 })
    marqueeDelayRef.current = window.setTimeout(() => {
      marqueeDelayRef.current = null
      setMarquee({
        status: "running",
        offset: distance,
        duration: marqueeDuration(distance),
      })
    }, MARQUEE_DELAY_MS)
  }

  function handleNameLeave() {
    clearMarqueeDelay()
    setMarquee((previous) =>
      previous.status === "idle" ? previous : { ...idleMarquee },
    )
  }

  useEffect(() => {
    if (!hasPreview) {
      return
    }

    let cancelled = false
    let objectUrl: string | null = null

    async function loadPreview() {
      try {
        const response = await fetch(`/api/materials/${file.id}/preview`, {
          headers: { "X-Session-Id": sessionId },
        })
        if (!response.ok) {
          throw new Error(`HTTP ${response.status}`)
        }
        const blob = await response.blob()
        objectUrl = URL.createObjectURL(blob)
        if (!cancelled) {
          setPreviewUrl(objectUrl)
        }
      } catch {
        if (!cancelled) {
          setPreviewFailed(true)
        }
      }
    }

    void loadPreview()

    return () => {
      cancelled = true
      if (objectUrl !== null) {
        URL.revokeObjectURL(objectUrl)
      }
    }
  }, [file.id, hasPreview, sessionId])

  const placeholder = materialPreviewPlaceholder(hasPreview, previewFailed)

  return (
    <li
      data-testid={`material-${file.id}`}
      className="group relative w-40 shrink-0 snap-start overflow-hidden rounded-lg border bg-background"
    >
      <button
        ref={openButtonRef}
        type="button"
        onClick={() => setPreviewOpen(true)}
        aria-label={`Открыть ${file.name}`}
        className="block w-full text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <div className="relative aspect-[4/3] bg-muted/30">
          {previewUrl !== null ? (
            <img
              src={previewUrl}
              alt={`Превью ${file.name}`}
              className="h-full w-full object-cover"
            />
          ) : (
            <div className="flex h-full items-center justify-center text-xs text-muted-foreground">
              {placeholder}
            </div>
          )}
          <Badge
            variant="secondary"
            data-testid={`material-badge-${file.id}`}
            className="absolute left-2 top-2"
          >
            {materialTypeLabel(file.name)}
          </Badge>
        </div>

        <div className="space-y-1 px-2 py-2">
          <div
            ref={nameRef}
            data-testid={`material-name-${file.id}`}
            data-marquee={marquee.status}
            onMouseEnter={handleNameEnter}
            onMouseLeave={handleNameLeave}
            className={`overflow-hidden whitespace-nowrap text-sm ${
              marquee.status === "running" ? "" : "material-name-fade"
            }`}
          >
            <span
              className="inline-block will-change-transform transition-transform motion-reduce:transition-none"
              style={{
                transform:
                  marquee.offset === 0
                    ? "translateX(0)"
                    : `translateX(-${marquee.offset}px)`,
                transitionDuration: `${marquee.duration}ms`,
              }}
            >
              {file.name}
            </span>
          </div>

          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] text-muted-foreground">
              {formatMaterialSize(file.size)}
            </span>
          </div>
        </div>
      </button>

      <button
        type="button"
        onClick={() => onRemove(file.id)}
        aria-label={`Удалить ${file.name}`}
        className="pointer-events-none absolute right-1.5 top-1.5 inline-flex h-7 w-7 items-center justify-center rounded-full bg-background/90 text-base leading-none text-destructive/70 opacity-0 shadow-sm transition-opacity hover:bg-destructive/10 hover:text-destructive focus-visible:pointer-events-auto focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-destructive/40 group-hover:pointer-events-auto group-hover:opacity-100"
      >
        <span aria-hidden="true">×</span>
      </button>

      {previewOpen && (
        <MaterialViewer
          file={file}
          sessionId={sessionId}
          previewUrl={previewUrl}
          previewFailed={previewFailed}
          returnFocusRef={openButtonRef}
          onClose={() => setPreviewOpen(false)}
          onRemove={onRemove}
        />
      )}
    </li>
  )
}
