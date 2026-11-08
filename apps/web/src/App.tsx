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
import { MAX_CONTEXT_CHARS } from "@/lib/contracts"
import {
  WebSocketSessionClient,
  type ConnectionStatus,
  type SessionClient,
} from "@/lib/sessionClient"

type HealthResponse = {
  status: string
  version: string
}

type HealthState =
  | { kind: "loading" }
  | { kind: "ready"; health: HealthResponse }
  | { kind: "error"; message: string }

type SessionPhase = "idle" | "connecting" | "active" | "stopping" | "ended"

type TranscriptEntry = {
  segmentId: string
  text: string
  startMs: number
  endMs: number
  status: "partial" | "final"
}

type AppProps = {
  createSessionClient?: () => SessionClient
  createAudioCapture?: () => AudioCapture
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

const primaryButtonClass =
  "inline-flex min-h-11 items-center justify-center rounded-lg bg-primary px-5 text-sm font-medium text-primary-foreground shadow transition-colors hover:bg-primary/90 disabled:pointer-events-none disabled:opacity-50"

const secondaryButtonClass =
  "inline-flex min-h-11 items-center justify-center rounded-lg border bg-background px-5 text-sm font-medium shadow-sm transition-colors hover:bg-muted disabled:pointer-events-none disabled:opacity-50"

const microphoneError =
  "Не удалось получить доступ к микрофону. Разрешите доступ в настройках браузера и попробуйте снова."

function formatTimestamp(milliseconds: number): string {
  const totalSeconds = Math.floor(milliseconds / 1000)
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  return `${minutes}:${seconds.toString().padStart(2, "0")}`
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
}: AppProps = {}) {
  const [healthState, setHealthState] = useState<HealthState>({ kind: "loading" })
  const [client] = useState<SessionClient>(createSessionClient)
  const [audioCapture] = useState<AudioCapture>(createAudioCapture)
  const [connection, setConnection] = useState<ConnectionStatus>(() => client.getStatus())
  const [phase, setPhase] = useState<SessionPhase>("idle")
  const [sessionId, setSessionId] = useState<string | null>(null)
  const [context, setContext] = useState("")
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const [transcript, setTranscript] = useState<TranscriptEntry[]>([])

  const phaseRef = useRef<SessionPhase>("idle")
  const pendingStartRef = useRef<{ context?: string } | null>(null)
  const captureRunningRef = useRef(false)
  const transcriptEndRef = useRef<HTMLDivElement | null>(null)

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
          setErrorMessage("Соединение потеряно. Начните сессию заново.")
        }
      }
    })

    const unsubscribeEvents = client.onServerEvent((event) => {
      switch (event.type) {
        case "session.started":
          setSessionId(event.sessionId)
          updatePhase("active")
          setErrorMessage(null)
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
          break
        case "session.ended":
          stopCapture()
          setSessionId(null)
          updatePhase("ended")
          break
        case "error":
          setErrorMessage(event.message)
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
    transcriptEndRef.current?.scrollIntoView?.({ behavior: "smooth", block: "end" })
  }, [transcript])

  async function handleStart() {
    setErrorMessage(null)
    updatePhase("connecting")

    try {
      await audioCapture.start(handleAudioFrame)
      captureRunningRef.current = true
    } catch {
      captureRunningRef.current = false
      updatePhase("idle")
      setErrorMessage(microphoneError)
      return
    }

    if (phaseRef.current !== "connecting") {
      audioCapture.stop()
      captureRunningRef.current = false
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
    client.send({ type: "session.stop" })
  }

  function handleContextChange(event: ChangeEvent<HTMLTextAreaElement>) {
    setContext(event.target.value.slice(0, MAX_CONTEXT_CHARS))
  }

  const canStart = phase === "idle" || phase === "ended"
  const contextDisabled =
    phase === "connecting" || phase === "active" || phase === "stopping"

  return (
    <main className="min-h-dvh bg-background px-4 py-10 sm:py-16">
      <div className="mx-auto flex w-full max-w-xl flex-col gap-6">
        <header className="space-y-2">
          <p className="text-sm font-semibold uppercase tracking-widest text-muted-foreground">
            Sotto
          </p>
          <h1 className="text-3xl font-semibold tracking-tight">Ассистент на паре</h1>
          <p className="text-muted-foreground">
            Слушайте лекцию — промежуточная стенограмма появится здесь. Ответы появятся в
            следующем обновлении.
          </p>
        </header>

        <Card>
          <CardHeader>
            <CardTitle>Сессия</CardTitle>
            <CardDescription>
              Контекст помогает ассистенту позже отвечать по теме лекции.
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

            <div className="grid gap-2 text-sm sm:grid-cols-2">
              <p>
                Соединение:{" "}
                <span className="font-medium">{connectionLabels[connection]}</span>
              </p>
              <p>
                Сессия: <span className="font-medium">{phaseLabels[phase]}</span>
              </p>
            </div>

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
                Начать сессию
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
            <div
              data-testid="transcript"
              aria-live="polite"
              className="max-h-80 space-y-3 overflow-y-auto"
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
                          ? "text-sm text-foreground"
                          : "text-sm italic text-muted-foreground"
                      }
                    >
                      {entry.text}
                    </p>
                  </div>
                ))
              )}
              <div ref={transcriptEndRef} />
            </div>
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
