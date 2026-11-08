import { useCallback, useEffect, useRef, useState, type ChangeEvent } from "react"

import { Badge } from "@/components/ui/badge"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import { MicrophoneAudioCapture, type AudioCapture } from "@/lib/audioCapture"
import { presentAnswer } from "@/lib/answerMarkers"
import { MAX_CONTEXT_CHARS } from "@/lib/contracts"
import {
  AUTO_ANSWER_DEDUP_MS,
  looksLikeQuestion,
} from "@/lib/questionDetector"
import {
  WebSocketSessionClient,
  type ConnectionStatus,
  type SessionClient,
} from "@/lib/sessionClient"
import { BrowserWakeLockManager, type WakeLockManager } from "@/lib/wakeLock"

type HealthResponse = {
  status: string
  version: string
}

type HealthState =
  | { kind: "loading" }
  | { kind: "ready"; health: HealthResponse }
  | { kind: "error"; message: string }

type SessionPhase = "idle" | "connecting" | "active" | "stopping" | "ended"

type MicrophoneState = "off" | "requesting" | "on"

type TranscriptEntry = {
  segmentId: string
  text: string
  startMs: number
  endMs: number
  status: "partial" | "final"
}

type AnswerState = {
  answerId: string
  question: string
  text: string
  status: "streaming" | "done" | "error"
  errorMessage: string | null
}

type AnswerRequest = {
  question?: string
}

type SlideFile = {
  id: string
  name: string
  size: number
  chars: number
}

type SlidesResponse = {
  files: SlideFile[]
}

type AppProps = {
  createSessionClient?: () => SessionClient
  createAudioCapture?: () => AudioCapture
  createWakeLock?: () => WakeLockManager
}

const connectionLabels: Record<ConnectionStatus, string> = {
  idle: "не подключено",
  connecting: "подключение…",
  open: "подключено",
  closed: "закрыто",
  error: "ошибка соединения",
}

const phaseLabels: Record<SessionPhase, string> = {
  idle: "не начата",
  connecting: "запускается…",
  active: "активна",
  stopping: "завершается…",
  ended: "завершена",
}

const microphoneLabels: Record<MicrophoneState, string> = {
  off: "выключен",
  requesting: "запрашивается…",
  on: "включён",
}

const primaryButtonClass =
  "inline-flex min-h-11 items-center justify-center rounded-lg bg-primary px-5 text-sm font-medium text-primary-foreground shadow transition-colors hover:bg-primary/90 disabled:pointer-events-none disabled:opacity-50"

const secondaryButtonClass =
  "inline-flex min-h-11 items-center justify-center rounded-lg border bg-background px-5 text-sm font-medium shadow-sm transition-colors hover:bg-muted disabled:pointer-events-none disabled:opacity-50"

const microphoneError =
  "Не удалось получить доступ к микрофону. Разрешите доступ в настройках браузера и попробуйте снова."

const wakeLockUnavailableMessage =
  "Браузер не удерживает экран включённым. Не блокируйте телефон во время сессии — иначе запись остановится."

const inactiveTabMessage =
  "Вкладка стала неактивной — запись остановлена. Вернитесь на вкладку и нажмите «Остановить», затем начните новую сессию."

function formatTimestamp(milliseconds: number): string {
  const totalSeconds = Math.floor(milliseconds / 1000)
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  return `${minutes}:${seconds.toString().padStart(2, "0")}`
}

function formatBytes(bytes: number): string {
  if (bytes < 1024 * 1024) {
    return `${Math.max(1, Math.round(bytes / 1024))} КБ`
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} МБ`
}

async function responseError(response: Response): Promise<string> {
  try {
    const body = (await response.json()) as { detail?: string }
    return body.detail ?? `Ошибка загрузки (${response.status})`
  } catch {
    return `Ошибка загрузки (${response.status})`
  }
}

function upsertTranscriptEntry(
  entries: TranscriptEntry[],
  entry: TranscriptEntry,
): TranscriptEntry[] {
  const existing = entries.find((item) => item.segmentId === entry.segmentId)
  if (entry.status === "partial" && existing?.status === "final") {
    return entries
  }

  const next =
    existing === undefined
      ? [...entries, entry]
      : entries.map((item) => (item.segmentId === entry.segmentId ? entry : item))

  return next.sort((left, right) => left.startMs - right.startMs)
}

export function App({
  createSessionClient = () => new WebSocketSessionClient(),
  createAudioCapture = () => new MicrophoneAudioCapture(),
  createWakeLock = () => new BrowserWakeLockManager(),
}: AppProps = {}) {
  const [healthState, setHealthState] = useState<HealthState>({ kind: "loading" })
  const [client] = useState<SessionClient>(createSessionClient)
  const [audioCapture] = useState<AudioCapture>(createAudioCapture)
  const [wakeLock] = useState<WakeLockManager>(createWakeLock)
  const [connection, setConnection] = useState<ConnectionStatus>(() => client.getStatus())
  const [phase, setPhase] = useState<SessionPhase>("idle")
  const [microphone, setMicrophone] = useState<MicrophoneState>("off")
  const [sessionId, setSessionId] = useState<string | null>(null)
  const [context, setContext] = useState("")
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const [transcript, setTranscript] = useState<TranscriptEntry[]>([])
  const [question, setQuestion] = useState("")
  const [answer, setAnswer] = useState<AnswerState | null>(null)
  const [lastAnswerRequest, setLastAnswerRequest] = useState<AnswerRequest | null>(null)
  const [copied, setCopied] = useState(false)
  const [wakeLockWarning, setWakeLockWarning] = useState<string | null>(null)
  const [browserNotice, setBrowserNotice] = useState<string | null>(null)
  const [connectionLost, setConnectionLost] = useState(false)
  const [transcriptAtBottom, setTranscriptAtBottom] = useState(true)
  const [autoAnswerEnabled, setAutoAnswerEnabled] = useState(() => {
    try {
      return window.localStorage.getItem("sotto:auto-answer") !== "false"
    } catch {
      return true
    }
  })
  const [slideFiles, setSlideFiles] = useState<SlideFile[]>([])
  const [slideError, setSlideError] = useState<string | null>(null)
  const [uploadingSlides, setUploadingSlides] = useState(false)

  const phaseRef = useRef<SessionPhase>("idle")
  const pendingStartRef = useRef<{ context?: string } | null>(null)
  const captureRunningRef = useRef(false)
  const transcriptRef = useRef<HTMLDivElement | null>(null)
  const answerEndRef = useRef<HTMLDivElement | null>(null)
  const autoAnswerEnabledRef = useRef(autoAnswerEnabled)
  const answerRef = useRef<AnswerState | null>(null)
  const lastAutoQuestionRef = useRef<{ at: number } | null>(null)
  const answerRequestInFlightRef = useRef(false)

  const updatePhase = useCallback((next: SessionPhase) => {
    phaseRef.current = next
    setPhase(next)
  }, [])

  const stopCapture = useCallback(() => {
    if (!captureRunningRef.current) {
      return
    }
    captureRunningRef.current = false
    audioCapture.stop()
    setMicrophone("off")
  }, [audioCapture])

  const handleAudioFrame = useCallback(
    (frame: ArrayBuffer) => {
      if (phaseRef.current !== "active" || client.getStatus() !== "open") {
        return
      }
      try {
        client.sendAudio(frame)
      } catch {
        // The socket may close between the status check and the send.
      }
    },
    [client],
  )

  const sendStart = useCallback(
    (pending: { context?: string }) => {
      if (pending.context === undefined) {
        client.send({ type: "session.start" })
      } else {
        client.send({ type: "session.start", context: pending.context })
      }
    },
    [client],
  )

  useEffect(() => {
    const controller = new AbortController()

    async function loadHealth() {
      try {
        const response = await fetch("/api/health", { signal: controller.signal })
        if (!response.ok) {
          throw new Error(`API ответил с кодом ${response.status}`)
        }
        const health = (await response.json()) as HealthResponse
        setHealthState({ kind: "ready", health })
      } catch (error) {
        if (controller.signal.aborted) {
          return
        }
        setHealthState({
          kind: "error",
          message: error instanceof Error ? error.message : "Неизвестная ошибка",
        })
      }
    }

    void loadHealth()

    return () => controller.abort()
  }, [])

  useEffect(() => {
    const unsubscribeStatus = client.onStatusChange((status) => {
      setConnection(status)

      if (status === "open" && pendingStartRef.current !== null) {
        const pending = pendingStartRef.current
        pendingStartRef.current = null
        sendStart(pending)
      }

      if (status === "closed" || status === "error") {
        pendingStartRef.current = null
        if (
          phaseRef.current === "connecting" ||
          phaseRef.current === "active" ||
          phaseRef.current === "stopping"
        ) {
          stopCapture()
          updatePhase("idle")
          setSessionId(null)
          setErrorMessage(null)
          setConnectionLost(true)
          setBrowserNotice(null)
          setWakeLockWarning(null)
          setSlideFiles([])
          setSlideError(null)
          answerRequestInFlightRef.current = false
          setAnswer((previous) =>
            previous?.status === "streaming"
              ? {
                  ...previous,
                  status: "error",
                  errorMessage: "Соединение потеряно.",
                }
              : previous,
          )
        }
      }
    })

    const unsubscribeEvents = client.onServerEvent((event) => {
      switch (event.type) {
        case "session.started":
          setSessionId(event.sessionId)
          updatePhase("active")
          setErrorMessage(null)
          setConnectionLost(false)
          setBrowserNotice(null)
          setAnswer(null)
          setLastAnswerRequest(null)
          setCopied(false)
          setSlideFiles([])
          setSlideError(null)
          answerRequestInFlightRef.current = false
          break
        case "transcript.partial":
          setTranscript((previous) =>
            upsertTranscriptEntry(previous, {
              segmentId: event.segmentId,
              text: event.text,
              startMs: event.startMs,
              endMs: event.endMs,
              status: "partial",
            }),
          )
          break
        case "transcript.final":
          setTranscript((previous) =>
            upsertTranscriptEntry(previous, {
              segmentId: event.segmentId,
              text: event.text,
              startMs: event.startMs,
              endMs: event.endMs,
              status: "final",
            }),
          )
          {
            const trimmed = event.text.trim()
            const lastAuto = lastAutoQuestionRef.current
            const now = Date.now()
            if (
              autoAnswerEnabledRef.current &&
              phaseRef.current === "active" &&
              answerRef.current?.status !== "streaming" &&
              !answerRequestInFlightRef.current &&
              looksLikeQuestion(trimmed) &&
              (lastAuto === null || now - lastAuto.at >= AUTO_ANSWER_DEDUP_MS)
            ) {
              lastAutoQuestionRef.current = { at: now }
              answerRequestInFlightRef.current = true
              setLastAnswerRequest({ question: trimmed })
              setErrorMessage(null)
              setAnswer(null)
              setCopied(false)
              client.send({ type: "answer.request", question: trimmed })
            }
          }
          break
        case "session.ended":
          stopCapture()
          setSessionId(null)
          updatePhase("ended")
          setWakeLockWarning(null)
          setTranscript([])
          setSlideFiles([])
          setSlideError(null)
          answerRequestInFlightRef.current = false
          setAnswer((previous) =>
            previous?.status === "streaming"
              ? {
                  ...previous,
                  status: "error",
                  errorMessage: "Сессия завершена.",
                }
              : previous,
          )
          break
        case "answer.started":
          answerRequestInFlightRef.current = false
          setAnswer({
            answerId: event.answerId,
            question: event.question,
            text: "",
            status: "streaming",
            errorMessage: null,
          })
          setCopied(false)
          break
        case "answer.delta":
          setAnswer((previous) =>
            previous?.answerId === event.answerId
              ? { ...previous, text: previous.text + event.text }
              : previous,
          )
          break
        case "answer.done":
          answerRequestInFlightRef.current = false
          setAnswer((previous) =>
            previous?.answerId === event.answerId
              ? { ...previous, text: event.text, status: "done" }
              : previous,
          )
          break
        case "error":
          answerRequestInFlightRef.current = false
          if (event.code === "llm_failed") {
            setAnswer((previous) =>
              previous === null
                ? previous
                : {
                    ...previous,
                    status: "error",
                    errorMessage: event.message,
                  },
            )
          } else {
            setErrorMessage(event.message)
          }
          break
        default:
          break
      }
    })

    return () => {
      unsubscribeStatus()
      unsubscribeEvents()
      stopCapture()
      client.disconnect()
    }
  }, [client, sendStart, stopCapture, updatePhase])

  useEffect(() => {
    const container = transcriptRef.current
    if (container !== null && transcriptAtBottom) {
      container.scrollTop = container.scrollHeight
    }
  }, [transcript, transcriptAtBottom])

  useEffect(() => {
    autoAnswerEnabledRef.current = autoAnswerEnabled
  }, [autoAnswerEnabled])

  useEffect(() => {
    answerRef.current = answer
  }, [answer])

  useEffect(() => {
    answerEndRef.current?.scrollIntoView?.({ behavior: "smooth", block: "end" })
  }, [answer?.text])

  useEffect(() => {
    if (phase !== "active") {
      wakeLock.release()
      return
    }

    let cancelled = false
    void wakeLock.request().then((granted) => {
      if (!cancelled) {
        setWakeLockWarning(granted ? null : wakeLockUnavailableMessage)
      }
    })
    return () => {
      cancelled = true
    }
  }, [phase, wakeLock])

  useEffect(() => {
    return () => {
      wakeLock.release()
    }
  }, [wakeLock])

  useEffect(() => {
    function handleVisibilityChange() {
      if (document.visibilityState === "hidden") {
        if (phaseRef.current === "active") {
          stopCapture()
          setBrowserNotice(inactiveTabMessage)
        }
        return
      }

      if (phaseRef.current === "active") {
        void wakeLock.request().then((granted) => {
          setWakeLockWarning(granted ? null : wakeLockUnavailableMessage)
        })
      }
    }

    document.addEventListener("visibilitychange", handleVisibilityChange)
    return () => document.removeEventListener("visibilitychange", handleVisibilityChange)
  }, [client, stopCapture, updatePhase, wakeLock])

  function requestAnswer(useLastPhrase: boolean) {
    if (phaseRef.current !== "active") {
      return
    }
    const trimmed = question.trim()
    if (!useLastPhrase && trimmed === "") {
      return
    }

    const request: AnswerRequest = useLastPhrase ? {} : { question: trimmed }
    setLastAnswerRequest(request)
    setErrorMessage(null)
    setAnswer(null)
    setCopied(false)
    answerRequestInFlightRef.current = true
    if (request.question === undefined) {
      client.send({ type: "answer.request" })
    } else {
      client.send({ type: "answer.request", question: request.question })
    }
  }

  function retryAnswer() {
    if (lastAnswerRequest === null || phaseRef.current !== "active") {
      return
    }
    setErrorMessage(null)
    setAnswer(null)
    setCopied(false)
    answerRequestInFlightRef.current = true
    if (lastAnswerRequest.question === undefined) {
      client.send({ type: "answer.request" })
    } else {
      client.send({ type: "answer.request", question: lastAnswerRequest.question })
    }
  }

  async function handleCopyAnswer() {
    if (answer === null) {
      return
    }
    const presented = presentAnswer(answer.text)
    if (presented.text === "") {
      return
    }
    try {
      await navigator.clipboard.writeText(presented.text)
      setCopied(true)
    } catch {
      setErrorMessage("Не удалось скопировать ответ. Скопируйте текст вручную.")
    }
  }

  function handleTranscriptScroll() {
    const container = transcriptRef.current
    if (container === null) {
      return
    }
    const distanceToBottom =
      container.scrollHeight - container.scrollTop - container.clientHeight
    setTranscriptAtBottom(distanceToBottom <= 24)
  }

  function handleAutoAnswerChange(enabled: boolean) {
    setAutoAnswerEnabled(enabled)
    try {
      window.localStorage.setItem("sotto:auto-answer", enabled ? "true" : "false")
    } catch {
      // Private browsing or a storage quota error must not break control.
    }
  }

  async function handleSlideFiles(event: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(event.target.files ?? [])
    event.target.value = ""
    if (files.length === 0) {
      return
    }
    if (sessionId === null) {
      setSlideError("Сначала начните сессию.")
      return
    }
    if (slideFiles.length + files.length > 5) {
      setSlideError("На сессию можно загрузить не больше 5 файлов.")
      return
    }
    const oversized = files.find((file) => file.size > 50 * 1024 * 1024)
    if (oversized !== undefined) {
      setSlideError(`Файл «${oversized.name}» больше 50 МБ.`)
      return
    }

    setSlideError(null)
    setUploadingSlides(true)
    try {
      let latest = slideFiles
      for (const file of files) {
        const response = await fetch("/api/slides", {
          method: "POST",
          headers: {
            "X-Session-Id": sessionId,
            "X-Filename": encodeURIComponent(file.name),
          },
          body: file,
        })
        if (!response.ok) {
          throw new Error(await responseError(response))
        }
        const payload = (await response.json()) as SlidesResponse
        latest = payload.files
        setSlideFiles(latest)
      }
    } catch (error) {
      setSlideError(
        error instanceof Error ? error.message : "Не удалось загрузить слайды.",
      )
    } finally {
      setUploadingSlides(false)
    }
  }

  async function removeSlide(fileId: string) {
    if (sessionId === null) {
      return
    }
    setSlideError(null)
    try {
      const response = await fetch(`/api/slides/${fileId}`, {
        method: "DELETE",
        headers: { "X-Session-Id": sessionId },
      })
      if (!response.ok) {
        throw new Error(await responseError(response))
      }
      const payload = (await response.json()) as SlidesResponse
      setSlideFiles(payload.files)
    } catch (error) {
      setSlideError(
        error instanceof Error ? error.message : "Не удалось удалить файл.",
      )
    }
  }

  function scrollTranscriptToBottom() {
    const container = transcriptRef.current
    if (container !== null) {
      container.scrollTop = container.scrollHeight
    }
    setTranscriptAtBottom(true)
  }

  function handleRestart() {
    if (
      phaseRef.current === "connecting" ||
      phaseRef.current === "active" ||
      phaseRef.current === "stopping"
    ) {
      return
    }
    setConnectionLost(false)
    setErrorMessage(null)
    setBrowserNotice(null)
    setAnswer(null)
    setTranscript([])
    setSessionId(null)
    updatePhase("idle")
    client.disconnect()
    void handleStart()
  }

  async function handleStart() {
    setErrorMessage(null)
    setConnectionLost(false)
    setBrowserNotice(null)
    setWakeLockWarning(null)
    setMicrophone("requesting")
    updatePhase("connecting")

    try {
      await audioCapture.start(handleAudioFrame)
      captureRunningRef.current = true
      setMicrophone("on")
    } catch {
      captureRunningRef.current = false
      setMicrophone("off")
      updatePhase("idle")
      setErrorMessage(microphoneError)
      return
    }

    if (phaseRef.current !== "connecting") {
      audioCapture.stop()
      captureRunningRef.current = false
      setMicrophone("off")
      return
    }

    const trimmedContext = context.trim()
    const pending = trimmedContext === "" ? {} : { context: trimmedContext }
    pendingStartRef.current = pending

    if (client.getStatus() === "open") {
      pendingStartRef.current = null
      sendStart(pending)
    } else {
      client.connect()
    }
  }

  function handleStop() {
    if (phaseRef.current !== "active") {
      return
    }
    stopCapture()
    updatePhase("stopping")
    setWakeLockWarning(null)
    client.send({ type: "session.stop" })
  }

  function handleContextChange(event: ChangeEvent<HTMLTextAreaElement>) {
    setContext(event.target.value.slice(0, MAX_CONTEXT_CHARS))
  }

  const canStart = phase === "idle" || phase === "ended"
  const presentedAnswer = answer === null ? null : presentAnswer(answer.text)
  const contextDisabled =
    phase === "connecting" || phase === "active" || phase === "stopping"
  const answerStreaming = answer?.status === "streaming"
  const canAsk = phase === "active" && !answerStreaming
  const recognitionLabel =
    phase === "active"
      ? microphone === "on"
        ? "идёт распознавание"
        : "приостановлено"
      : phase === "stopping"
        ? "завершается"
        : "нет"

  return (
    <main className="safe-page min-h-dvh bg-background">
      <div className="mx-auto flex w-full max-w-xl flex-col gap-6">
        <header className="space-y-2">
          <p className="text-sm font-semibold uppercase tracking-widest text-muted-foreground">
            Sotto
          </p>
          <h1 className="text-3xl font-semibold tracking-tight">Ассистент на паре</h1>
          <p className="text-muted-foreground">
            Слушайте лекцию — стенограмма появится здесь, а по вопросу можно получить
            краткий ответ по материалам занятия.
          </p>
        </header>

        <Card>
          <CardHeader>
            <CardTitle>Сессия</CardTitle>
            <CardDescription>
              Контекст помогает ассистенту отвечать по теме лекции. Держите вкладку
              активной и экран включённым: при сворачивании браузер останавливает
              микрофон.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-5">
            <div className="space-y-2">
              <label htmlFor="lecture-context" className="text-sm font-medium">
                Контекст лекции
              </label>
              <textarea
                id="lecture-context"
                value={context}
                onChange={handleContextChange}
                maxLength={MAX_CONTEXT_CHARS}
                disabled={contextDisabled}
                rows={4}
                placeholder="Тема, ключевые термины, имена — всё, что поможет ассистенту."
                className="w-full resize-y rounded-lg border bg-background px-3 py-2 text-sm shadow-sm outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-60"
              />
              <p className="text-right text-xs text-muted-foreground" aria-live="polite">
                {context.length} / {MAX_CONTEXT_CHARS}
              </p>
            </div>

            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm font-medium">Слайды лекции</p>
                <label
                  htmlFor="slide-upload"
                  className={`${secondaryButtonClass} ${
                    phase !== "active" || uploadingSlides
                      ? "pointer-events-none opacity-50"
                      : "cursor-pointer"
                  }`}
                >
                  {uploadingSlides ? "Загружаем…" : "Добавить файлы"}
                </label>
                <input
                  id="slide-upload"
                  type="file"
                  multiple
                  accept=".pdf,.pptx,.docx,.txt,.md"
                  onChange={(event) => void handleSlideFiles(event)}
                  disabled={phase !== "active" || uploadingSlides}
                  className="sr-only"
                />
              </div>
              <p className="text-xs text-muted-foreground">
                PDF, PPTX, DOCX, TXT, MD · до 50 МБ. Слайды действуют только в текущей сессии: после остановки загрузите их заново.
              </p>

              {slideError !== null && (
                <p
                  role="alert"
                  className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive"
                >
                  {slideError}
                </p>
              )}

              {slideFiles.length > 0 && (
                <ul className="space-y-1 text-sm">
                  {slideFiles.map((file) => (
                    <li
                      key={file.id}
                      className="flex items-center justify-between gap-2 rounded-lg border px-3 py-2"
                    >
                      <span className="min-w-0 break-words">
                        {file.name}{" "}
                        <span className="text-xs text-muted-foreground">
                          {formatBytes(file.size)}
                        </span>
                      </span>
                      <button
                        type="button"
                        onClick={() => void removeSlide(file.id)}
                        aria-label={`Удалить ${file.name}`}
                        className="shrink-0 text-sm font-medium underline underline-offset-2"
                      >
                        Удалить
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div className="grid gap-2 text-sm sm:grid-cols-3">
              <p>
                Соединение:{" "}
                <span className="font-medium">{connectionLabels[connection]}</span>
              </p>
              <p>
                Сессия: <span className="font-medium">{phaseLabels[phase]}</span>
              </p>
              <p>
                Микрофон:{" "}
                <span className="font-medium">{microphoneLabels[microphone]}</span>
              </p>
              <p className="sm:col-span-3">
                Распознавание:{" "}
                <span className="font-medium">{recognitionLabel}</span>
              </p>
            </div>

            {wakeLockWarning !== null && (
              <p
                role="status"
                className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900"
              >
                {wakeLockWarning}
              </p>
            )}

            {browserNotice !== null && (
              <p
                role="alert"
                className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900"
              >
                {browserNotice}
              </p>
            )}

            {connectionLost && (
              <div
                role="alert"
                className="flex flex-col gap-3 rounded-lg border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive sm:flex-row sm:items-center sm:justify-between"
              >
                <p>
                  <span className="font-semibold">Соединение потеряно.</span>{" "}
                  Автоматического переподключения нет.
                </p>
                <button
                  type="button"
                  onClick={handleRestart}
                  className={primaryButtonClass}
                >
                  Начать заново
                </button>
              </div>
            )}

            {sessionId !== null && (
              <p className="text-xs text-muted-foreground">ID сессии: {sessionId}</p>
            )}

            <div className="flex flex-wrap gap-3">
              <button
                type="button"
                onClick={handleStart}
                disabled={!canStart}
                className={primaryButtonClass}
              >
                Слушать лекцию
              </button>
              <button
                type="button"
                onClick={handleStop}
                disabled={phase !== "active"}
                className={secondaryButtonClass}
              >
                Остановить
              </button>
            </div>

            {errorMessage !== null && (
              <div
                role="alert"
                className="flex items-start justify-between gap-3 rounded-lg border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive"
              >
                <p>{errorMessage}</p>
                <button
                  type="button"
                  onClick={() => setErrorMessage(null)}
                  className="shrink-0 font-medium underline underline-offset-2"
                >
                  Закрыть
                </button>
              </div>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Стенограмма</CardTitle>
            <CardDescription>
              Промежуточные фразы обновляются по мере распознавания, финальные
              появляются после паузы в речи.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <div className="relative">
              <div
                ref={transcriptRef}
                onScroll={handleTranscriptScroll}
                data-testid="transcript"
                aria-live="polite"
                className="h-[40dvh] min-h-64 max-h-[32rem] space-y-3 overflow-y-auto pr-2"
              >
                {transcript.length === 0 ? (
                  <p className="text-sm text-muted-foreground">
                    Пока тишина. Начните сессию и говорите.
                  </p>
                ) : (
                  transcript.map((entry) => (
                    <div
                      key={entry.segmentId}
                      data-testid={`transcript-entry-${entry.segmentId}`}
                      data-status={entry.status}
                      className="space-y-1"
                    >
                      <p className="text-xs font-medium tabular-nums text-muted-foreground">
                        {formatTimestamp(entry.startMs)}
                        {entry.status === "partial" && (
                          <span className="ml-2 font-normal italic">распознаётся…</span>
                        )}
                      </p>
                      <p
                        className={
                          entry.status === "final"
                            ? "break-words text-sm text-foreground"
                            : "break-words text-sm italic text-muted-foreground"
                        }
                      >
                        {entry.text}
                      </p>
                    </div>
                  ))
                )}
              </div>

              {!transcriptAtBottom && (
                <button
                  type="button"
                  onClick={scrollTranscriptToBottom}
                  aria-label="Прокрутить стенограмму вниз"
                  className="absolute bottom-2 right-3 rounded-full border bg-background px-3 py-1 text-xs font-medium shadow-sm hover:bg-muted"
                >
                  Вниз
                </button>
              )}
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Ответ по лекции</CardTitle>
            <CardDescription>
              Введите вопрос или возьмите последнюю финальную фразу стенограммы.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <label className="flex items-start gap-2 text-sm">
              <input
                type="checkbox"
                checked={autoAnswerEnabled}
                onChange={(event) => handleAutoAnswerChange(event.target.checked)}
                className="mt-1 h-4 w-4 rounded border"
              />
              <span>
                <span className="font-medium">Авто-ответ на вопросы</span>
                <span className="block text-xs text-muted-foreground">
                  Автоматически отвечать, когда распознанная фраза похожа на вопрос.
                </span>
              </span>
            </label>

            <div className="flex flex-col gap-2 sm:flex-row">
              <input
                type="text"
                aria-label="Вопрос к лекции"
                value={question}
                onChange={(event) => setQuestion(event.target.value)}
                disabled={phase !== "active"}
                placeholder="Что непонятно в лекции?"
                className="min-h-11 w-full rounded-lg border bg-background px-3 py-2 text-base shadow-sm outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-60 sm:text-sm"
              />
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => requestAnswer(false)}
                  disabled={!canAsk || question.trim() === ""}
                  className={primaryButtonClass}
                >
                  Ответить
                </button>
                <button
                  type="button"
                  onClick={() => requestAnswer(true)}
                  disabled={!canAsk}
                  className={secondaryButtonClass}
                >
                  Ответить сейчас
                </button>
              </div>
            </div>

            {answer === null ? (
              <p className="text-sm text-muted-foreground">Ответ появится здесь.</p>
            ) : (
              <div
                data-testid="answer"
                data-status={answer.status}
                data-general={presentedAnswer?.isGeneral ?? false}
                className="space-y-3 rounded-lg border bg-muted/30 px-4 py-3"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <p className="text-xs text-muted-foreground">Вопрос: {answer.question}</p>
                  {presentedAnswer?.isGeneral === true && (
                    <Badge variant="secondary" data-testid="general-answer-badge">
                      Общий ответ
                    </Badge>
                  )}
                </div>
                <div aria-live="polite" className="space-y-1">
                  <p className="whitespace-pre-wrap break-words text-sm text-foreground">
                    {presentedAnswer?.text ?? ""}
                    {answer.status === "streaming" && (
                      <span aria-hidden="true" className="ml-0.5 animate-pulse">
                        ▍
                      </span>
                    )}
                  </p>
                  <div ref={answerEndRef} />
                </div>

                {answer.status === "error" && answer.errorMessage !== null && (
                  <div
                    role="alert"
                    className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive"
                  >
                    {answer.errorMessage}
                  </div>
                )}

                <div className="flex flex-wrap gap-2 text-sm">
                  <button
                    type="button"
                    onClick={() => void handleCopyAnswer()}
                    disabled={(presentedAnswer?.text ?? "") === ""}
                    className={secondaryButtonClass}
                  >
                    {copied ? "Скопировано" : "Копировать"}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setAnswer(null)
                      setCopied(false)
                    }}
                    className={secondaryButtonClass}
                  >
                    Закрыть
                  </button>
                  {answer.status === "error" && lastAnswerRequest !== null && (
                    <button
                      type="button"
                      onClick={retryAnswer}
                      disabled={phase !== "active"}
                      className={primaryButtonClass}
                    >
                      Повторить
                    </button>
                  )}
                </div>
              </div>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex flex-wrap items-center justify-between gap-3">
              <span>Статус API</span>
              {healthState.kind === "loading" && <Badge variant="secondary">проверяем…</Badge>}
              {healthState.kind === "ready" && <Badge>работает</Badge>}
              {healthState.kind === "error" && (
                <Badge variant="destructive">недоступен</Badge>
              )}
            </CardTitle>
            <CardDescription>FastAPI health-check через прокси Vite.</CardDescription>
          </CardHeader>
          <CardContent aria-live="polite">
            {healthState.kind === "loading" && (
              <p className="text-sm text-muted-foreground">
                Проверяем соединение с API…
              </p>
            )}
            {healthState.kind === "ready" && (
              <p className="text-sm text-muted-foreground">
                Версия API: {healthState.health.version}
              </p>
            )}
            {healthState.kind === "error" && (
              <div className="space-y-1 text-sm">
                <p className="font-medium text-destructive">
                  Не удалось получить статус API.
                </p>
                <p className="text-muted-foreground">
                  {healthState.message}. Убедитесь, что API запущен командой{" "}
                  <code className="rounded bg-muted px-1 py-0.5 font-mono text-xs">
                    npm run dev
                  </code>
                  .
                </p>
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </main>
  )
}
