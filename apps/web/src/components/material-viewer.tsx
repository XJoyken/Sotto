import {
  useEffect,
  useId,
  useRef,
  useState,
  type MouseEvent,
  type RefObject,
} from "react"
import { createPortal } from "react-dom"

import { XIcon } from "@/components/icons"
import { responseError } from "@/lib/http"
import {
  isPdfMaterial,
  materialPreviewPlaceholder,
  type MaterialFile,
} from "@/lib/materials"

type MaterialViewerProps = {
  file: MaterialFile
  sessionId: string
  previewUrl: string | null
  previewFailed: boolean
  returnFocusRef?: RefObject<HTMLElement | null>
  onClose: () => void
  onRemove: (fileId: string) => void
}

const focusableSelector =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])'

export function MaterialViewer({
  file,
  sessionId,
  previewUrl,
  previewFailed,
  returnFocusRef,
  onClose,
  onRemove,
}: MaterialViewerProps) {
  const titleId = useId()
  const dialogRef = useRef<HTMLDivElement | null>(null)
  const closeButtonRef = useRef<HTMLButtonElement | null>(null)
  const previouslyFocusedRef = useRef<HTMLElement | null>(null)
  const onCloseRef = useRef(onClose)
  const [opening, setOpening] = useState(false)
  const [openError, setOpenError] = useState<string | null>(null)
  const placeholder = materialPreviewPlaceholder(
    file.has_preview === true,
    previewFailed,
  )

  useEffect(() => {
    onCloseRef.current = onClose
  }, [onClose])

  useEffect(() => {
    previouslyFocusedRef.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null
    const explicitReturnTarget = returnFocusRef?.current ?? null
    const dialog = dialogRef.current
    const root = document.getElementById("root")
    const rootWasInert = root?.hasAttribute("inert") ?? false
    root?.setAttribute("inert", "")
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = "hidden"
    closeButtonRef.current?.focus()

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.preventDefault()
        onCloseRef.current()
        return
      }
      if (event.key !== "Tab" || dialog === null) {
        return
      }
      const focusable = Array.from(
        dialog.querySelectorAll<HTMLElement>(focusableSelector),
      )
      if (focusable.length === 0) {
        event.preventDefault()
        dialog.focus()
        return
      }
      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      if (event.shiftKey) {
        if (
          document.activeElement === first ||
          document.activeElement === dialog
        ) {
          event.preventDefault()
          last.focus()
        }
        return
      }
      if (document.activeElement === last) {
        event.preventDefault()
        first.focus()
      }
    }

    document.addEventListener("keydown", handleKeyDown)

    return () => {
      document.removeEventListener("keydown", handleKeyDown)
      if (!rootWasInert) {
        root?.removeAttribute("inert")
      }
      document.body.style.overflow = previousOverflow
      const returnTarget = explicitReturnTarget ?? previouslyFocusedRef.current
      returnTarget?.focus()
    }
  }, [returnFocusRef])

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
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      tabIndex={-1}
      data-testid={`material-viewer-${file.id}`}
      onClick={handleBackdropClick}
      className="fixed inset-0 z-50 flex flex-col items-center justify-center gap-4 overflow-y-auto bg-black/75 p-4 backdrop-blur-sm focus:outline-none sm:p-8"
    >
      <button
        ref={closeButtonRef}
        type="button"
        onClick={onClose}
        aria-label="Закрыть просмотр"
        className="absolute right-4 top-4 inline-flex h-11 w-11 items-center justify-center rounded-full bg-white/10 text-white transition-colors hover:bg-white/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
      >
        <XIcon className="h-5 w-5" />
      </button>

      <div className="flex max-h-[70vh] w-full max-w-3xl items-center justify-center overflow-hidden rounded-xl border border-white/10 bg-white/5">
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
            className="inline-flex min-h-11 items-center justify-center rounded-md bg-white px-5 text-sm font-medium text-black transition-colors hover:bg-white/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70 disabled:opacity-60"
          >
            {opening ? "Открываем…" : "Открыть в новой вкладке"}
          </button>
        )}
        <button
          type="button"
          onClick={() => onRemove(file.id)}
          aria-label={`Удалить ${file.name}`}
          className="inline-flex min-h-11 items-center justify-center rounded-md border border-destructive/40 px-5 text-sm font-medium text-destructive-text transition-colors hover:bg-destructive/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-destructive-text"
        >
          Удалить
        </button>
      </div>

      {openError !== null && (
        <p role="alert" className="text-sm text-destructive-text">
          {openError}
        </p>
      )}
    </div>,
    document.body,
  )
}
