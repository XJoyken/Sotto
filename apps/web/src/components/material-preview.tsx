import {
  useEffect,
  useId,
  useRef,
  useState,
  type MouseEvent,
  type RefObject,
} from "react"
import { createPortal } from "react-dom"

import { responseError } from "@/lib/http"
import { isPdfMaterial, type MaterialFile } from "@/lib/materials"

type MaterialPreviewProps = {
  file: MaterialFile
  sessionId: string
  previewUrl: string | null
  previewFailed: boolean
  returnFocusRef?: RefObject<HTMLElement | null>
  onClose: () => void
  onRemove: (fileId: string) => void
}

export function MaterialPreview({
  file,
  sessionId,
  previewUrl,
  previewFailed,
  returnFocusRef,
  onClose,
  onRemove,
}: MaterialPreviewProps) {
  const titleId = useId()
  const closeButtonRef = useRef<HTMLButtonElement | null>(null)
  const previouslyFocusedRef = useRef<HTMLElement | null>(null)
  const [opening, setOpening] = useState(false)
  const [openError, setOpenError] = useState<string | null>(null)
  const hasPreview = file.has_preview === true
  const placeholder =
    hasPreview && !previewFailed ? "Загружаем превью…" : "Превью нет"

  useEffect(() => {
    previouslyFocusedRef.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null
    const explicitReturnTarget = returnFocusRef?.current ?? null
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = "hidden"
    closeButtonRef.current?.focus()

    return () => {
      document.body.style.overflow = previousOverflow
      const returnTarget = explicitReturnTarget ?? previouslyFocusedRef.current
      returnTarget?.focus()
    }
  }, [returnFocusRef])

  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.preventDefault()
        onClose()
      }
    }
    document.addEventListener("keydown", handleKeyDown)
    return () => document.removeEventListener("keydown", handleKeyDown)
  }, [onClose])

  function handleBackdropClick(event: MouseEvent<HTMLDivElement>) {
    if (event.target === event.currentTarget) {
      onClose()
    }
  }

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

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      data-testid={`material-preview-${file.id}`}
      onClick={handleBackdropClick}
      className="fixed inset-0 z-50 flex flex-col items-center justify-center gap-4 overflow-y-auto bg-black/75 p-4 backdrop-blur-sm sm:p-8"
    >
      <button
        ref={closeButtonRef}
        type="button"
        onClick={onClose}
        aria-label="Закрыть просмотр"
        className="absolute right-4 top-4 inline-flex h-10 w-10 items-center justify-center rounded-full bg-white/10 text-2xl leading-none text-white transition-colors hover:bg-white/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
      >
        <span aria-hidden="true">×</span>
      </button>

      <div className="flex max-h-[70vh] w-full max-w-3xl items-center justify-center overflow-hidden rounded-xl bg-white/5">
        {previewUrl !== null ? (
          <img
            src={previewUrl}
            alt={`Превью ${file.name}`}
            className="max-h-[70vh] w-auto max-w-full object-contain"
          />
        ) : (
          <p className="px-6 py-16 text-sm text-white/80">{placeholder}</p>
        )}
      </div>

      <p
        id={titleId}
        className="w-full max-w-3xl break-words text-center text-base font-medium text-white"
      >
        {file.name}
      </p>

      <div className="flex flex-wrap items-center justify-center gap-3">
        {isPdfMaterial(file) && (
          <button
            type="button"
            onClick={() => void openPdf()}
            disabled={opening}
            className="rounded-full bg-white px-4 py-2 text-sm font-medium text-black transition-colors hover:bg-white/90 disabled:opacity-60"
          >
            {opening ? "Открываем…" : "Открыть в новой вкладке"}
          </button>
        )}
        <button
          type="button"
          onClick={() => onRemove(file.id)}
          aria-label={`Удалить ${file.name}`}
          className="rounded-full border border-red-300/50 px-4 py-2 text-sm font-medium text-red-200 transition-colors hover:bg-red-500/20"
        >
          Удалить
        </button>
      </div>

      {openError !== null && (
        <p role="alert" className="text-sm text-red-200">
          {openError}
        </p>
      )}
    </div>,
    document.body,
  )
}
