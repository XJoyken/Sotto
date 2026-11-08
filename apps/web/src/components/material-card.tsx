import { useEffect, useState } from "react"

import { Badge } from "@/components/ui/badge"
import {
  formatMaterialSize,
  isPdfMaterial,
  materialTypeLabel,
  type MaterialFile,
} from "@/lib/materials"

type MaterialCardProps = {
  file: MaterialFile
  sessionId: string
  onRemove: (fileId: string) => void
}

async function responseError(response: Response): Promise<string> {
  try {
    const body = (await response.json()) as { detail?: string }
    return body.detail ?? `Ошибка открытия (${response.status})`
  } catch {
    return `Ошибка открытия (${response.status})`
  }
}

export function MaterialCard({ file, sessionId, onRemove }: MaterialCardProps) {
  const hasPreview = file.has_preview === true
  const [previewUrl, setPreviewUrl] = useState<string | null>(null)
  const [previewFailed, setPreviewFailed] = useState(false)
  const [opening, setOpening] = useState(false)
  const [openError, setOpenError] = useState<string | null>(null)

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
        throw new Error(await responseError(response))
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
      className="overflow-hidden rounded-lg border"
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
          className="absolute right-2 top-2"
        >
          {materialTypeLabel(file.name)}
        </Badge>
      </div>

      <div className="flex items-center justify-between gap-2 px-3 py-2">
        <span className="min-w-0 break-words text-sm">
          {file.name}{" "}
          <span className="text-xs text-muted-foreground">
            {formatMaterialSize(file.size)}
          </span>
        </span>
        <div className="flex shrink-0 items-center gap-2 text-sm">
          {isPdfMaterial(file) && (
            <button
              type="button"
              onClick={() => void openPdf()}
              disabled={opening}
              className="font-medium underline underline-offset-2 disabled:opacity-50"
            >
              Открыть PDF
            </button>
          )}
          <button
            type="button"
            onClick={() => onRemove(file.id)}
            aria-label={`Удалить ${file.name}`}
            className="font-medium underline underline-offset-2"
          >
            Удалить
          </button>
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
