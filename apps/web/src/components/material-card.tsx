import { useEffect, useRef, useState } from "react"

import { Badge } from "@/components/ui/badge"
import { responseError } from "@/lib/http"
import {
  formatMaterialSize,
  isPdfMaterial,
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
  const [opening, setOpening] = useState(false)
  const [openError, setOpenError] = useState<string | null>(null)
  const [marquee, setMarquee] = useState<MarqueeState>(idleMarquee)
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

  async function openPdf() {
    if (opening) {
      return
    }
    setOpening(true)
    setOpenError(null)
    try {
      const response = await fetch(`/api/materials/${file.id}/content`, {
        headers: { "X-Session-Id": sessionId },
      })
      if (!response.ok) {
        throw new Error(await responseError(response, "Ошибка открытия"))
      }
      const blob = await response.blob()
      const objectUrl = URL.createObjectURL(blob)
      window.open(objectUrl, "_blank", "noopener,noreferrer")
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 60_000)
    } catch (error) {
      setOpenError(
        error instanceof Error ? error.message : "Не удалось открыть PDF.",
      )
    } finally {
      setOpening(false)
    }
  }

  const placeholder =
    hasPreview && !previewFailed ? "Загружаем превью…" : "Превью нет"

  return (
    <li
      data-testid={`material-${file.id}`}
      className="group w-40 shrink-0 snap-start overflow-hidden rounded-lg border bg-background"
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
        <button
          type="button"
          onClick={() => onRemove(file.id)}
          aria-label={`Удалить ${file.name}`}
          className="absolute right-1.5 top-1.5 inline-flex h-7 w-7 items-center justify-center rounded-full bg-background/90 text-base leading-none text-destructive/70 opacity-0 shadow-sm transition-opacity hover:bg-destructive/10 hover:text-destructive focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-destructive/40 group-hover:opacity-100"
        >
          <span aria-hidden="true">×</span>
        </button>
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
          {isPdfMaterial(file) && (
            <button
              type="button"
              onClick={() => void openPdf()}
              disabled={opening}
              className="shrink-0 text-[11px] font-medium underline underline-offset-2 disabled:opacity-50"
            >
              Открыть PDF
            </button>
          )}
        </div>
      </div>

      {openError !== null && (
        <p role="alert" className="px-3 pb-2 text-sm text-destructive">
          {openError}
        </p>
      )}
    </li>
  )
}
