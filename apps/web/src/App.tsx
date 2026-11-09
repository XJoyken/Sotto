import {
  useCallback,
  useEffect,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
  type ChangeEvent,
  type DragEvent,
} from "react"

import { AnswerHistory, type StreamingAnswer } from "@/components/answer-history"
import { Badge } from "@/components/ui/badge"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import { MaterialCard } from "@/components/material-card"
import { UnansweredQuestions } from "@/components/unanswered-questions"
import { MicrophoneAudioCapture, type AudioCapture } from "@/lib/audioCapture"
import { presentAnswer } from "@/lib/answerMarkers"
import { MAX_CONTEXT_CHARS, type AnswerRecord } from "@/lib/contracts"
import { responseError } from "@/lib/http"
import {
  MATERIAL_ACCEPT,
  MAX_MATERIAL_FILES,
  type MaterialFile,
  type MaterialsResponse,
  prepareMaterials,
} from "@/lib/materials"
import {
  addUnansweredQuestions,
  MAX_QUESTIONS_PER_REQUEST,
  takeSelectedUnansweredBatch,
  unansweredAction,
} from "@/lib/unansweredQuestions"
import {
  AUTO_ANSWER_DEDUP_MS,
  extractQuestions,
  focusQuestion,
  lastSentences,
  normalizeQuestionText,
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

type SessionPhase =
  | "idle"
  | "connecting"
  | "ready"
  | "active"
  | "stopping"
  | "paused"
  | "disconnected"
  | "ended"

type MicrophoneState = "off" | "requesting" | "on"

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
  connecting: "подключается…",
  ready: "готова",
  active: "активна",
  stopping: "приостанавливается…",
  paused: "пауза записи",
  disconnected: "нет связи",
  ended: "завершена",
}

const SESSION_STORAGE_KEY = "sotto:session-id"

function readStoredSessionId(): string | null {
  try {
    return window.localStorage.getItem(SESSION_STORAGE_KEY)
  } catch {
    return null
  }
}

function storeSessionId(sessionId: string): void {
  try {
    window.localStorage.setItem(SESSION_STORAGE_KEY, sessionId)
  } catch {
    // Private browsing or a storage quota error must not break the workspace.
  }
}

function clearStoredSessionId(): void {
  try {
    window.localStorage.removeItem(SESSION_STORAGE_KEY)
  } catch {
    // Private browsing must not break reset or session expiry.
  }
}

function isSessionAlive(phase: SessionPhase): boolean {
  return phase === "ready" || phase === "active" || phase === "paused"
}

function formatRestoredAt(startedAt: string): string {
  const started = new Date(startedAt)
  if (Number.isNaN(started.getTime())) {
    return "Сессия восстановлена."
  }
  const time = new Intl.DateTimeFormat("ru-RU", {
    hour: "2-digit",
    minute: "2-digit",
  }).format(started)
  const minutes = Math.max(0, Math.floor((Date.now() - started.getTime()) / 60_000))
  const age = minutes < 1 ? "меньше минуты" : `${minutes} мин`
  return `Сессия восстановлена: начата в ${time}, идёт ${age}.`
}

const microphoneLabels: Record<MicrophoneState, string> = {
  off: "выключен",
  requesting: "запрашивается…",
  on: "включён",
}

const focusRingClass =
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"

const primaryButtonClass =
  `inline-flex min-h-11 items-center justify-center rounded-md bg-primary px-5 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:pointer-events-none disabled:opacity-50 ${focusRingClass}`

const secondaryButtonClass =
  `inline-flex min-h-11 items-center justify-center rounded-md border border-border bg-background px-5 text-sm font-medium text-foreground transition-colors hover:bg-muted disabled:pointer-events-none disabled:opacity-50 ${focusRingClass}`

const dangerButtonClass =
  `inline-flex min-h-11 items-center justify-center rounded-md bg-destructive px-5 text-sm font-medium text-destructive-foreground transition-colors hover:bg-destructive/90 disabled:pointer-events-none disabled:opacity-50 ${focusRingClass}`

const microphoneError =
  "Не удалось получить доступ к микрофону. Разрешите доступ в настройках браузера и попробуйте снова."

const wakeLockUnavailableMessage =
  "Браузер не удерживает экран включённым. Не блокируйте телефон во время сессии, иначе запись остановится."

const inactiveTabMessage =
  "Вкладка стала неактивной: запись остановлена. Вернитесь на вкладку, нажмите «Остановить», затем «Слушать лекцию»."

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

function prependAnswer(
  entries: AnswerRecord[],
  record: AnswerRecord,
): AnswerRecord[] {
  return [record, ...entries.filter((entry) => entry.answerId !== record.answerId)]
}

function dedupeAnswers(entries: AnswerRecord[]): AnswerRecord[] {
  const byId = new Map<string, AnswerRecord>()
  for (const entry of entries) {
    byId.set(entry.answerId, entry)
  }
  return [...byId.values()]
}

function sortAnswersNewestFirst(entries: AnswerRecord[]): AnswerRecord[] {
  return dedupeAnswers(entries).sort((left, right) => {
    const leftTime = Date.parse(left.createdAt)
    const rightTime = Date.parse(right.createdAt)
    if (Number.isNaN(leftTime) || Number.isNaN(rightTime) || leftTime === rightTime) {
      return 0
    }
    return rightTime - leftTime
  })
}

type UnansweredState = {
  questions: string[]
  selected: string[]
}

type UnansweredAction =
  | { type: "addMany"; questions: string[] }
  | { type: "toggle"; question: string }
  | { type: "replace"; questions: string[] }
  | { type: "clear" }

const emptyUnansweredState: UnansweredState = { questions: [], selected: [] }

function retainListedQuestions(
  selected: string[],
  questions: string[],
): string[] {
  return selected.filter((question) => questions.includes(question))
}

function unansweredReducer(
  state: UnansweredState,
  action: UnansweredAction,
): UnansweredState {
  switch (action.type) {
    case "addMany": {
      const questions = addUnansweredQuestions(
        state.questions,
        action.questions,
      )
      if (questions === state.questions) {
        return state
      }
      return {
        questions,
        selected: retainListedQuestions(state.selected, questions),
      }
    }
    case "toggle": {
      if (!state.questions.includes(action.question)) {
        return state
      }
      if (state.selected.includes(action.question)) {
        return {
          ...state,
          selected: state.selected.filter(
            (question) => question !== action.question,
          ),
        }
      }
      if (state.selected.length >= MAX_QUESTIONS_PER_REQUEST) {
        return state
      }
      return { ...state, selected: [...state.selected, action.question] }
    }
    case "replace":
      return {
        questions: action.questions,
        selected: retainListedQuestions(state.selected, action.questions),
      }
    case "clear":
      return emptyUnansweredState
  }
}

type StreamingAnswerStore = {
  get: () => StreamingAnswer | null
  set: (answer: StreamingAnswer | null) => void
  subscribe: (listener: () => void) => () => void
}

/**
 * The store is the only stored streaming answer. Every write goes through set,
 * which notifies the subscribed App render, so no second state copy can drift.
 */
function createStreamingAnswerStore(): StreamingAnswerStore {
  let answer: StreamingAnswer | null = null
  const listeners = new Set<() => void>()

  return {
    get: () => answer,
    set: (next) => {
      answer = next
      for (const listener of listeners) {
        listener()
      }
    },
    subscribe: (listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
  }
}

function useStreamingAnswer() {
  const [store] = useState(createStreamingAnswerStore)
  const streamingAnswer = useSyncExternalStore(store.subscribe, store.get)
  return {
    streamingAnswer,
    streamingAnswerStore: store,
    setStreamingAnswer: store.set,
  }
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
  const [phase, setPhase] = useState<SessionPhase>("connecting")
  const [microphone, setMicrophone] = useState<MicrophoneState>("off")
  const [sessionId, setSessionId] = useState<string | null>(null)
  const [context, setContext] = useState("")
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const [transcript, setTranscript] = useState<TranscriptEntry[]>([])
  const [question, setQuestion] = useState("")
  const [answers, setAnswers] = useState<AnswerRecord[]>([])
  const { streamingAnswer, streamingAnswerStore, setStreamingAnswer } =
    useStreamingAnswer()
  const [expandedAnswerIds, setExpandedAnswerIds] = useState<Set<string>>(
    () => new Set(),
  )
  const [copiedAnswerId, setCopiedAnswerId] = useState<string | null>(null)
  const [answerPreparing, setAnswerPreparing] = useState(false)
  const [unanswered, dispatchUnanswered] = useReducer(
    unansweredReducer,
    emptyUnansweredState,
  )
  const unansweredQuestions = unanswered.questions
  const [wakeLockWarning, setWakeLockWarning] = useState<string | null>(null)
  const [browserNotice, setBrowserNotice] = useState<string | null>(null)
  const [connectionLost, setConnectionLost] = useState(false)
  const [restoredStartedAt, setRestoredStartedAt] = useState<string | null>(null)
  const [resetConfirmOpen, setResetConfirmOpen] = useState(false)
  const [transcriptAtBottom, setTranscriptAtBottom] = useState(true)
  const [autoAnswerEnabled, setAutoAnswerEnabled] = useState(() => {
    try {
      return window.localStorage.getItem("sotto:auto-answer") !== "false"
    } catch {
      return true
    }
  })
  const [materialFiles, setMaterialFiles] = useState<MaterialFile[]>([])
  const [materialError, setMaterialError] = useState<string | null>(null)
  const [uploadingMaterials, setUploadingMaterials] = useState(false)
  const [dragActive, setDragActive] = useState(false)

  const phaseRef = useRef<SessionPhase>("connecting")
  const sessionIdRef = useRef<string | null>(null)
  const storedSessionIdRef = useRef<string | null>(readStoredSessionId())
  const contextRef = useRef("")
  const syncedContextRef = useRef("")
  const showRestoreHintRef = useRef(true)
  const desiredRecordingRef = useRef(false)
  const startingRef = useRef(false)
  const captureRunningRef = useRef(false)
  const transcriptRef = useRef<HTMLDivElement | null>(null)
  const autoAnswerEnabledRef = useRef(autoAnswerEnabled)
  const lastAutoQuestionRef = useRef<{ at: number } | null>(null)
  const answerRequestInFlightRef = useRef(false)
  const finalSegmentsRef = useRef(new Set<string>())
  const materialFilesRef = useRef<MaterialFile[]>([])
  const uploadingMaterialsRef = useRef(false)

  const updatePhase = useCallback((next: SessionPhase) => {
    phaseRef.current = next
    setPhase(next)
  }, [])

  const recordAnswer = useCallback((record: AnswerRecord) => {
    setAnswers((previous) => prependAnswer(previous, record))
    setExpandedAnswerIds(new Set([record.answerId]))
    setCopiedAnswerId(null)
  }, [])

  const clearAnswerHistory = useCallback(() => {
    setAnswers([])
    setExpandedAnswerIds(new Set())
    setCopiedAnswerId(null)
  }, [])

  const clearAnswers = useCallback(() => {
    setStreamingAnswer(null)
    setAnswerPreparing(false)
    answerRequestInFlightRef.current = false
    clearAnswerHistory()
  }, [clearAnswerHistory, setStreamingAnswer])

  const clearUnansweredQuestions = useCallback(() => {
    dispatchUnanswered({ type: "clear" })
  }, [])

  const stopCapture = useCallback(() => {
    desiredRecordingRef.current = false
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

  const sendStart = useCallback(() => {
    const trimmedContext = contextRef.current.trim()
    if (trimmedContext === "") {
      client.send({ type: "session.start" })
    } else {
      client.send({ type: "session.start", context: trimmedContext })
    }
  }, [client])

  const sendContextUpdate = useCallback(
    (value: string) => {
      const trimmed = value.trim()
      if (
        sessionIdRef.current === null ||
        syncedContextRef.current === trimmed ||
        client.getStatus() !== "open"
      ) {
        return
      }
      try {
        client.send({ type: "session.context", context: trimmed })
        syncedContextRef.current = trimmed
      } catch {
        // The next change, reconnect, or recording start retries the update.
      }
    },
    [client],
  )

  const attachSession = useCallback(() => {
    const stored = storedSessionIdRef.current
    if (stored !== null && stored !== "") {
      client.send({ type: "session.restore", sessionId: stored })
      return
    }
    sendStart()
  }, [client, sendStart])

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

  const loadSessionMaterials = useCallback(async (id: string) => {
    try {
      const response = await fetch("/api/materials", {
        headers: { "X-Session-Id": id },
      })
      if (!response.ok) {
        return
      }
      const payload = (await response.json()) as { files?: MaterialFile[] }
      if (sessionIdRef.current === id && Array.isArray(payload.files)) {
        materialFilesRef.current = payload.files
        setMaterialFiles(payload.files)
      }
    } catch {
      // Restoring the material list is best-effort; the session stays usable.
    }
  }, [])

  const recoverMissingSession = useCallback(() => {
    if (sessionIdRef.current === null && storedSessionIdRef.current === null) {
      return
    }
    clearStoredSessionId()
    storedSessionIdRef.current = null
    sessionIdRef.current = null
    setSessionId(null)
    setTranscript([])
    materialFilesRef.current = []
    setMaterialFiles([])
    setMaterialError(null)
    setRestoredStartedAt(null)
    setResetConfirmOpen(false)
    answerRequestInFlightRef.current = false
    setAnswerPreparing(false)
    clearUnansweredQuestions()
    clearAnswers()
    updatePhase("connecting")
    if (client.getStatus() === "open") {
      sendStart()
    } else {
      client.connect()
    }
  }, [clearAnswers, clearUnansweredQuestions, client, sendStart, updatePhase])

  useEffect(() => {
    const unsubscribeStatus = client.onStatusChange((status) => {
      setConnection(status)

      if (status === "open") {
        attachSession()
        return
      }

      if (status === "closed" || status === "error") {
        if (
          phaseRef.current === "connecting" ||
          phaseRef.current === "ready" ||
          phaseRef.current === "active" ||
          phaseRef.current === "stopping" ||
          phaseRef.current === "paused"
        ) {
          stopCapture()
          updatePhase("disconnected")
          setErrorMessage(null)
          setConnectionLost(true)
          setBrowserNotice(null)
          setWakeLockWarning(null)
          setResetConfirmOpen(false)
          answerRequestInFlightRef.current = false
          setAnswerPreparing(false)
          clearUnansweredQuestions()
          const activeAnswer = streamingAnswerStore.get()
          if (activeAnswer !== null) {
            recordAnswer({
              answerId: activeAnswer.answerId,
              question: activeAnswer.question,
              status: "error",
              text: null,
              error: "Соединение потеряно.",
              createdAt: new Date().toISOString(),
            })
            setStreamingAnswer(null)
          }
        }
      }
    })

    const unsubscribeEvents = client.onServerEvent((event) => {
      switch (event.type) {
        case "session.started": {
          const previousSessionId = sessionIdRef.current
          const serverContext = event.context ?? ""
          const pendingContext = contextRef.current.trim()
          const hasPendingContext =
            event.restored &&
            pendingContext !== syncedContextRef.current &&
            pendingContext !== serverContext
          sessionIdRef.current = event.sessionId
          storedSessionIdRef.current = event.sessionId
          storeSessionId(event.sessionId)
          setSessionId(event.sessionId)
          setErrorMessage(null)
          setConnectionLost(false)
          setBrowserNotice(null)
          setWakeLockWarning(null)
          setResetConfirmOpen(false)
          setContext(hasPendingContext ? pendingContext : serverContext)
          contextRef.current = hasPendingContext ? pendingContext : serverContext
          syncedContextRef.current = serverContext
          if (event.restored) {
            clearAnswerHistory()
          } else {
            clearUnansweredQuestions()
            clearAnswers()
          }
          if (hasPendingContext) {
            sendContextUpdate(pendingContext)
          }

          if (event.restored) {
            if (showRestoreHintRef.current) {
              setRestoredStartedAt(event.startedAt)
            }
            void loadSessionMaterials(event.sessionId)
          } else {
            setRestoredStartedAt(null)
            finalSegmentsRef.current.clear()
            setTranscript([])
            materialFilesRef.current = []
            setMaterialFiles([])
            setMaterialError(null)
            if (previousSessionId !== null && previousSessionId !== event.sessionId) {
              setQuestion("")
            }
          }

          if (desiredRecordingRef.current) {
            updatePhase("active")
          } else {
            updatePhase("ready")
          }
          break
        }
        case "answer.history": {
          const ordered = sortAnswersNewestFirst(event.answers)
          setAnswers(ordered)
          setExpandedAnswerIds(
            new Set(
              streamingAnswerStore.get() === null && ordered.length > 0
                ? [ordered[0].answerId]
                : [],
            ),
          )
          setCopiedAnswerId(null)
          break
        }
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
        case "transcript.final": {
          const alreadyFinal = finalSegmentsRef.current.has(event.segmentId)
          finalSegmentsRef.current.add(event.segmentId)
          setTranscript((previous) =>
            upsertTranscriptEntry(previous, {
              segmentId: event.segmentId,
              text: event.text,
              startMs: event.startMs,
              endMs: event.endMs,
              status: "final",
            }),
          )
          if (!event.replay) {
            const focusedQuestion = focusQuestion(event.text)
            const extractedQuestions = extractQuestions(event.text)
            const lastAuto = lastAutoQuestionRef.current
            const now = Date.now()
            const shouldAutoAnswer =
              !alreadyFinal &&
              autoAnswerEnabledRef.current &&
              phaseRef.current === "active" &&
              streamingAnswerStore.get() === null &&
              !answerRequestInFlightRef.current &&
              (lastAuto === null || now - lastAuto.at >= AUTO_ANSWER_DEDUP_MS)
            if (focusedQuestion !== null && shouldAutoAnswer) {
              lastAutoQuestionRef.current = { at: now }
              answerRequestInFlightRef.current = true
              setAnswerPreparing(true)
              setErrorMessage(null)
              setCopiedAnswerId(null)
              client.send({ type: "answer.request", question: focusedQuestion })
              if (!alreadyFinal) {
                const focusedKey = normalizeQuestionText(focusedQuestion)
                const remaining = extractedQuestions.filter(
                  (question) =>
                    !focusedKey.includes(normalizeQuestionText(question)),
                )
                if (remaining.length > 0) {
                  dispatchUnanswered({ type: "addMany", questions: remaining })
                }
              }
            } else if (!alreadyFinal && extractedQuestions.length > 0) {
              dispatchUnanswered({
                type: "addMany",
                questions: extractedQuestions,
              })
            }
          }
          break
        }
        case "session.paused":
          desiredRecordingRef.current = false
          updatePhase("paused")
          setWakeLockWarning(null)
          setMicrophone("off")
          break
        case "session.ended":
          if (
            sessionIdRef.current === null ||
            sessionIdRef.current === event.sessionId
          ) {
            sessionIdRef.current = null
            storedSessionIdRef.current = null
            clearStoredSessionId()
          }
          stopCapture()
          updatePhase("ended")
          setSessionId(null)
          setWakeLockWarning(null)
          setRestoredStartedAt(null)
          setResetConfirmOpen(false)
          finalSegmentsRef.current.clear()
          setTranscript([])
          materialFilesRef.current = []
          setMaterialFiles([])
          setMaterialError(null)
          answerRequestInFlightRef.current = false
          setAnswerPreparing(false)
          clearUnansweredQuestions()
          clearAnswers()
          break
        case "answer.started": {
          const startedAnswer: StreamingAnswer = {
            answerId: event.answerId,
            question: event.question,
            text: "",
            startedAt: new Date().toISOString(),
          }
          answerRequestInFlightRef.current = false
          setAnswerPreparing(false)
          setStreamingAnswer(startedAnswer)
          setExpandedAnswerIds(new Set())
          setCopiedAnswerId(null)
          break
        }
        case "answer.delta": {
          const activeAnswer = streamingAnswerStore.get()
          if (activeAnswer !== null && activeAnswer.answerId === event.answerId) {
            const next = {
              ...activeAnswer,
              text: activeAnswer.text + event.text,
            }
            setStreamingAnswer(next)
          }
          break
        }
        case "answer.done": {
          answerRequestInFlightRef.current = false
          setAnswerPreparing(false)
          const activeAnswer = streamingAnswerStore.get()
          setStreamingAnswer(null)
          if (activeAnswer !== null && activeAnswer.answerId === event.answerId) {
            recordAnswer({
              answerId: event.answerId,
              question: activeAnswer.question,
              status: "done",
              text: event.text,
              error: null,
              createdAt: new Date().toISOString(),
            })
          } else {
            setAnswers((previous) =>
              previous.map((entry) =>
                entry.answerId === event.answerId
                  ? { ...entry, status: "done", text: event.text, error: null }
                  : entry,
              ),
            )
          }
          break
        }
        case "error":
          answerRequestInFlightRef.current = false
          setAnswerPreparing(false)
          if (event.code === "llm_failed") {
            const activeAnswer = streamingAnswerStore.get()
            setStreamingAnswer(null)
            if (activeAnswer !== null) {
              recordAnswer({
                answerId: activeAnswer.answerId,
                question: activeAnswer.question,
                status: "error",
                text: null,
                error: event.message,
                createdAt: new Date().toISOString(),
              })
            } else {
              setErrorMessage(event.message)
            }
          } else if (event.code === "session_not_found") {
            recoverMissingSession()
          } else {
            setErrorMessage(event.message)
          }
          break
        default:
          break
      }
    })

    client.connect()

    return () => {
      unsubscribeStatus()
      unsubscribeEvents()
      stopCapture()
      client.disconnect()
    }
  }, [
    attachSession,
    clearAnswerHistory,
    clearAnswers,
    clearUnansweredQuestions,
    client,
    loadSessionMaterials,
    recordAnswer,
    recoverMissingSession,
    sendContextUpdate,
    setStreamingAnswer,
    stopCapture,
    streamingAnswerStore,
    updatePhase,
  ])

  useEffect(() => {
    const container = transcriptRef.current
    if (container !== null && transcriptAtBottom) {
      container.scrollTop = container.scrollHeight
    }
  }, [transcript, transcriptAtBottom])

  useEffect(() => {
    contextRef.current = context
  }, [context])

  useEffect(() => {
    autoAnswerEnabledRef.current = autoAnswerEnabled
  }, [autoAnswerEnabled])

  useEffect(() => {
    materialFilesRef.current = materialFiles
  }, [materialFiles])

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

  function sendAnswerRequest(questionText: string | null) {
    setErrorMessage(null)
    setCopiedAnswerId(null)
    answerRequestInFlightRef.current = true
    setAnswerPreparing(true)
    if (questionText === null) {
      client.send({ type: "answer.request" })
    } else {
      client.send({ type: "answer.request", question: questionText })
    }
  }

  function requestAnswer() {
    if (
      !isSessionAlive(phaseRef.current) ||
      answerRequestInFlightRef.current ||
      streamingAnswerStore.get() !== null
    ) {
      return
    }
    const trimmed = question.trim()
    let questionText: string | null
    if (trimmed !== "") {
      questionText = trimmed
    } else {
      const action = unansweredAction(
        unansweredQuestions,
        unanswered.selected,
      )
      const batch = takeSelectedUnansweredBatch(
        unansweredQuestions,
        action.questions,
      )
      if (batch !== null) {
        questionText = batch.question
        dispatchUnanswered({ type: "replace", questions: batch.remaining })
      } else {
        const transcriptTail = lastSentences(
          transcript.map((entry) => entry.text),
        )
        questionText = transcriptTail !== "" ? transcriptTail : null
      }
    }
    sendAnswerRequest(questionText)
  }

  function sendUnansweredQuestions(questionsToSend: readonly string[]) {
    if (
      !isSessionAlive(phaseRef.current) ||
      answerRequestInFlightRef.current ||
      streamingAnswerStore.get() !== null
    ) {
      return
    }
    const batch = takeSelectedUnansweredBatch(
      unansweredQuestions,
      questionsToSend,
    )
    if (batch === null) {
      return
    }
    dispatchUnanswered({ type: "replace", questions: batch.remaining })
    sendAnswerRequest(batch.question)
  }

  function handleToggleAnswer(answerId: string) {
    setExpandedAnswerIds((previous) => {
      const next = new Set(previous)
      if (next.has(answerId)) {
        next.delete(answerId)
      } else {
        next.add(answerId)
      }
      return next
    })
  }

  async function handleCopyAnswer(
    answerId: string,
    rawText: string | null,
  ): Promise<void> {
    const presented = presentAnswer(rawText ?? "")
    if (presented.text === "") {
      return
    }
    try {
      await navigator.clipboard.writeText(presented.text)
      setCopiedAnswerId(answerId)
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

  async function uploadMaterials(files: File[]) {
    if (files.length === 0 || uploadingMaterialsRef.current) {
      return
    }
    const currentSessionId = sessionIdRef.current
    if (currentSessionId === null) {
      setMaterialError("Сначала начните сессию.")
      return
    }

    setMaterialError(null)
    uploadingMaterialsRef.current = true
    setUploadingMaterials(true)
    try {
      const prepared = await prepareMaterials(files, materialFilesRef.current)
      let latest = materialFilesRef.current
      for (const file of prepared) {
        const response = await fetch("/api/materials", {
          method: "POST",
          headers: {
            "X-Session-Id": currentSessionId,
            "X-Filename": encodeURIComponent(file.name),
          },
          body: file,
        })
        if (!response.ok) {
          throw new Error(await responseError(response, "Ошибка загрузки"))
        }
        const payload = (await response.json()) as MaterialsResponse
        if (Array.isArray(payload.files)) {
          latest = payload.files
          materialFilesRef.current = latest
          setMaterialFiles(latest)
        }
      }
    } catch (error) {
      setMaterialError(
        error instanceof Error ? error.message : "Не удалось загрузить материалы.",
      )
    } finally {
      uploadingMaterialsRef.current = false
      setUploadingMaterials(false)
    }
  }

  function handleMaterialFiles(event: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(event.target.files ?? [])
    event.target.value = ""
    void uploadMaterials(files)
  }

  function handleMaterialDragEnter(event: DragEvent<HTMLDivElement>) {
    if (!canUploadMaterials) {
      return
    }
    event.preventDefault()
    setDragActive(true)
  }

  function handleMaterialDragOver(event: DragEvent<HTMLDivElement>) {
    if (!canUploadMaterials) {
      return
    }
    event.preventDefault()
    if (event.dataTransfer) {
      event.dataTransfer.dropEffect = "copy"
    }
    setDragActive(true)
  }

  function handleMaterialDragLeave(event: DragEvent<HTMLDivElement>) {
    const target = event.relatedTarget
    if (target instanceof Node && event.currentTarget.contains(target)) {
      return
    }
    setDragActive(false)
  }

  function handleMaterialDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault()
    setDragActive(false)
    if (!canUploadMaterials) {
      return
    }
    void uploadMaterials(Array.from(event.dataTransfer?.files ?? []))
  }

  async function removeMaterial(fileId: string) {
    const currentSessionId = sessionIdRef.current
    if (currentSessionId === null) {
      return
    }
    setMaterialError(null)
    try {
      const response = await fetch(`/api/materials/${fileId}`, {
        method: "DELETE",
        headers: { "X-Session-Id": currentSessionId },
      })
      if (!response.ok) {
        throw new Error(await responseError(response, "Ошибка загрузки"))
      }
      const payload = (await response.json()) as MaterialsResponse
      if (Array.isArray(payload.files)) {
        materialFilesRef.current = payload.files
        setMaterialFiles(payload.files)
      }
    } catch (error) {
      setMaterialError(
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

  function handleReconnect() {
    setConnectionLost(false)
    setErrorMessage(null)
    setBrowserNotice(null)
    showRestoreHintRef.current = true
    updatePhase("connecting")
    if (client.getStatus() === "open") {
      attachSession()
      return
    }
    client.connect()
  }

  async function handleStart() {
    if (
      startingRef.current ||
      phaseRef.current === "connecting" ||
      phaseRef.current === "active" ||
      phaseRef.current === "stopping"
    ) {
      return
    }
    startingRef.current = true
    setErrorMessage(null)
    setConnectionLost(false)
    setBrowserNotice(null)
    setWakeLockWarning(null)
    setMicrophone("requesting")

    try {
      await audioCapture.start(handleAudioFrame)
      captureRunningRef.current = true
      setMicrophone("on")
    } catch {
      startingRef.current = false
      captureRunningRef.current = false
      setMicrophone("off")
      setErrorMessage(microphoneError)
      return
    }
    startingRef.current = false

    desiredRecordingRef.current = true

    if (client.getStatus() !== "open") {
      updatePhase("connecting")
      client.connect()
      return
    }

    if (sessionIdRef.current !== null && storedSessionIdRef.current !== null) {
      showRestoreHintRef.current = false
      updatePhase("connecting")
      try {
        client.send({
          type: "session.restore",
          sessionId: storedSessionIdRef.current,
        })
      } catch {
        updatePhase("disconnected")
        setConnectionLost(true)
      }
      return
    }

    updatePhase("connecting")
    sendStart()
  }

  function handleStop() {
    if (phaseRef.current !== "active") {
      return
    }
    stopCapture()
    updatePhase("stopping")
    setWakeLockWarning(null)
    try {
      client.send({ type: "session.stop" })
    } catch {
      updatePhase("disconnected")
      setConnectionLost(true)
    }
  }

  function handleResetRequest() {
    setResetConfirmOpen(true)
  }

  function handleResetCancel() {
    setResetConfirmOpen(false)
  }

  function handleResetConfirm() {
    setResetConfirmOpen(false)
    stopCapture()
    setWakeLockWarning(null)
    setErrorMessage(null)
    setBrowserNotice(null)
    answerRequestInFlightRef.current = false
    setAnswerPreparing(false)
    clearUnansweredQuestions()
    updatePhase("connecting")
    if (sessionIdRef.current === null) {
      if (client.getStatus() === "open") {
        sendStart()
      } else {
        client.connect()
      }
      return
    }
    try {
      client.send({ type: "session.reset" })
    } catch {
      updatePhase("disconnected")
      setConnectionLost(true)
    }
  }

  function handleContextChange(event: ChangeEvent<HTMLTextAreaElement>) {
    const value = event.target.value.slice(0, MAX_CONTEXT_CHARS)
    setContext(value)
    contextRef.current = value
    sendContextUpdate(value)
  }

  const canStart =
    phase === "idle" ||
    phase === "ready" ||
    phase === "paused" ||
    phase === "ended" ||
    phase === "disconnected"
  const sessionAlive = isSessionAlive(phase)
  const canUploadMaterials = sessionId !== null && !uploadingMaterials
  const contextDisabled =
    phase === "connecting" || phase === "active" || phase === "stopping"
  const answerBusy = answerPreparing || streamingAnswer !== null
  const canAsk = sessionAlive && !answerBusy
  const recognitionLabel =
    phase === "active"
      ? microphone === "on"
        ? "идёт распознавание"
        : "приостановлено"
      : phase === "stopping"
        ? "приостанавливается"
        : phase === "paused"
          ? "пауза"
          : "нет"

  return (
    <main className="safe-page min-h-dvh bg-background">
      <div className="mx-auto flex w-full max-w-xl flex-col gap-6">
        <header className="flex items-center justify-between gap-3 border-b border-border pb-4">
          <span className="inline-flex items-center gap-2 text-sm font-medium text-foreground">
            <span
              aria-hidden="true"
              className="h-2.5 w-2.5 rounded-full bg-primary"
            />
            Sotto
          </span>
          <span className="rounded-full border border-border px-2.5 py-0.5 text-xs text-muted-foreground">
            Пилот
          </span>
        </header>

        <div className="space-y-2">
          <h1 className="text-3xl font-semibold tracking-tight sm:text-4xl">
            Ассистент на паре
          </h1>
          <p className="text-pretty text-muted-foreground">
            Слушайте лекцию: стенограмма появится здесь, а по вопросу можно получить
            краткий ответ по материалам занятия.
          </p>
        </div>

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
                placeholder="Тема, ключевые термины, имена: всё, что поможет ассистенту."
                className="w-full resize-y rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:cursor-not-allowed disabled:opacity-60"
              />
              <p className="text-right text-xs text-muted-foreground" aria-live="polite">
                {context.length} / {MAX_CONTEXT_CHARS}
              </p>
            </div>

            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm font-medium">Материалы лекции</p>
                <span className="text-xs text-muted-foreground">
                  {materialFiles.length} / {MAX_MATERIAL_FILES}
                </span>
              </div>

              <div
                data-testid="material-drop-zone"
                data-dragging={dragActive ? "true" : "false"}
                role="group"
                aria-label="Зона загрузки материалов"
                onDragEnter={handleMaterialDragEnter}
                onDragOver={handleMaterialDragOver}
                onDragLeave={handleMaterialDragLeave}
                onDrop={handleMaterialDrop}
                className={`space-y-3 border-y border-dashed px-2 py-5 text-center transition-colors ${
                  dragActive
                    ? "border-primary bg-primary/10 ring-2 ring-primary/40"
                    : "border-muted-foreground/30"
                }`}
              >
                <p className="text-sm">
                  Перетащите файлы сюда или выберите их на устройстве.
                </p>
                <label
                  htmlFor="material-upload"
                  className={`${secondaryButtonClass} focus-within:ring-2 focus-within:ring-ring focus-within:ring-offset-2 focus-within:ring-offset-background ${
                    !canUploadMaterials
                      ? "pointer-events-none opacity-50"
                      : "cursor-pointer"
                  }`}
                >
                  {uploadingMaterials ? "Загружаем…" : "Добавить файлы"}
                  <input
                    id="material-upload"
                    type="file"
                    multiple
                    accept={MATERIAL_ACCEPT}
                    onChange={handleMaterialFiles}
                    disabled={!canUploadMaterials}
                    className="sr-only"
                  />
                </label>
                <p className="text-xs text-muted-foreground">
                  PDF, PPTX, DOCX, TXT, MD и фото JPEG, PNG, WebP, GIF. До 10 файлов,
                  50 МБ на файл и 150 МБ на сессию. Фото ужимаются до 1920px, у GIF
                  берётся первый кадр.
                </p>
              </div>

              {materialError !== null && (
                <p
                  role="alert"
                  className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive-text"
                >
                  {materialError}
                </p>
              )}

              {sessionId !== null && materialFiles.length > 0 && (
                <ul
                  data-testid="materials-strip"
                  aria-label="Материалы лекции"
                  className="flex snap-x snap-mandatory gap-3 overflow-x-auto pb-2 pt-1"
                >
                  {materialFiles.map((file) => (
                    <MaterialCard
                      key={file.id}
                      file={file}
                      sessionId={sessionId}
                      onRemove={(fileId) => {
                        void removeMaterial(fileId)
                      }}
                    />
                  ))}
                </ul>
              )}
            </div>

            <div className="flex flex-wrap gap-x-6 gap-y-2 text-sm">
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
              <p>
                Распознавание:{" "}
                <span className="font-medium">{recognitionLabel}</span>
              </p>
            </div>

            {restoredStartedAt !== null && (
              <p
                role="status"
                data-testid="restored-session-hint"
                className="rounded-lg border border-info/30 bg-info/10 px-3 py-2 text-sm text-info"
              >
                {formatRestoredAt(restoredStartedAt)}
              </p>
            )}

            {wakeLockWarning !== null && (
              <p
                role="status"
                className="rounded-lg border border-warning/30 bg-warning/10 px-3 py-2 text-sm text-warning"
              >
                {wakeLockWarning}
              </p>
            )}

            {browserNotice !== null && (
              <p
                role="alert"
                className="rounded-lg border border-warning/30 bg-warning/10 px-3 py-2 text-sm text-warning"
              >
                {browserNotice}
              </p>
            )}

            {connectionLost && (
              <div
                role="alert"
                className="flex flex-col gap-3 rounded-lg border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive-text sm:flex-row sm:items-center sm:justify-between"
              >
                <p>
                  <span className="font-semibold">Соединение потеряно.</span>{" "}
                  Сессия и её данные сохранены на сервере.
                </p>
                <button
                  type="button"
                  onClick={handleReconnect}
                  className={primaryButtonClass}
                >
                  Подключиться снова
                </button>
              </div>
            )}

            {sessionId !== null && (
              <p className="text-xs text-muted-foreground">
                Сессия сохранена, ID: {sessionId}
              </p>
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
              <button
                type="button"
                onClick={handleResetRequest}
                disabled={!sessionAlive}
                className={secondaryButtonClass}
              >
                Сбросить сессию
              </button>
            </div>

            {resetConfirmOpen && (
              <div
                role="alertdialog"
                aria-label="Подтверждение сброса сессии"
                aria-describedby="reset-confirm-description"
                className="space-y-3 rounded-lg border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive-text"
              >
                <p className="font-medium">Удалить материалы и стенограмму?</p>
                <p id="reset-confirm-description">
                  Начнётся новая лекционная сессия с чистого листа.
                </p>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={handleResetConfirm}
                    className={dangerButtonClass}
                  >
                    Сбросить
                  </button>
                  <button
                    type="button"
                    onClick={handleResetCancel}
                    className={secondaryButtonClass}
                    autoFocus
                  >
                    Отмена
                  </button>
                </div>
              </div>
            )}

            {errorMessage !== null && (
              <div
                role="alert"
                className="flex items-start justify-between gap-3 rounded-lg border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive-text"
              >
                <p>{errorMessage}</p>
                <button
                  type="button"
                  onClick={() => setErrorMessage(null)}
                  className="shrink-0 rounded-sm font-medium underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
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
                  className={`absolute bottom-2 right-3 rounded-md border border-border bg-background px-4 text-sm font-medium transition-colors hover:bg-muted ${focusRingClass} min-h-11`}
                >
                  Вниз
                </button>
              )}
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Вопрос ассистенту</CardTitle>
            <CardDescription>
              Спросите по теме лекции: ассистент ответит, опираясь на стенограмму и
              материалы.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <label className="flex cursor-pointer items-start gap-3 border-y border-border py-3 text-sm transition-colors hover:bg-muted/20 focus-within:ring-2 focus-within:ring-ring focus-within:ring-offset-2 focus-within:ring-offset-background">
              <input
                type="checkbox"
                checked={autoAnswerEnabled}
                onChange={(event) => handleAutoAnswerChange(event.target.checked)}
                className="peer sr-only"
              />
              <span
                aria-hidden="true"
                className="relative mt-0.5 h-6 w-11 shrink-0 rounded-full border bg-background transition-colors after:absolute after:left-0.5 after:top-0.5 after:h-[1.125rem] after:w-[1.125rem] after:rounded-full after:bg-muted-foreground after:shadow-sm after:transition-transform peer-checked:border-primary peer-checked:bg-primary peer-checked:after:translate-x-5 peer-checked:after:bg-primary-foreground peer-focus-visible:ring-2 peer-focus-visible:ring-ring peer-focus-visible:ring-offset-2"
              />
              <span className="space-y-0.5">
                <span className="block font-medium">Авто-ответ на вопросы</span>
                <span className="block text-xs text-muted-foreground">
                  Ассистент отвечает сам, когда в финальной фразе звучит вопрос.
                </span>
              </span>
            </label>

            <div className="space-y-2">
              <label htmlFor="student-question" className="text-sm font-medium">
                Задать свой вопрос
              </label>
              <input
                id="student-question"
                type="text"
                value={question}
                onChange={(event) => setQuestion(event.target.value)}
                disabled={!canAsk}
                aria-describedby="question-hint"
                placeholder="Например: что такое градиент?"
                className="min-h-11 w-full rounded-md border border-border bg-background px-3 py-2 text-base text-foreground outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:cursor-not-allowed disabled:opacity-60 sm:text-sm"
              />
              {unansweredQuestions.length > 0 && (
                <UnansweredQuestions
                  questions={unansweredQuestions}
                  selectedQuestions={unanswered.selected}
                  canSend={canAsk}
                  onToggleQuestion={(question) =>
                    dispatchUnanswered({ type: "toggle", question })
                  }
                  onSendQuestions={sendUnansweredQuestions}
                />
              )}
              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  onClick={requestAnswer}
                  disabled={!canAsk}
                  className={`${primaryButtonClass} w-full sm:w-auto`}
                >
                  Спросить
                </button>
                {answerBusy && (
                  <p role="status" className="text-sm text-muted-foreground">
                    Готовлю ответ…
                  </p>
                )}
              </div>
              <p id="question-hint" className="text-xs text-muted-foreground">
                {unansweredQuestions.length > 0
                  ? "Если поле пустое, ассистент ответит на вопросы из списка: все или последние пять."
                  : "Если поле пустое, ассистент ответит по последним двум предложениям стенограммы."}
              </p>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Ответы</CardTitle>
            <CardDescription>
              Все ответы текущей лекционной сессии от новых к старым. Свежий ответ
              развёрнут, старые свёрнуты до вопроса: коснитесь вопроса, чтобы
              перечитать ответ.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <AnswerHistory
              streaming={streamingAnswer}
              answers={answers}
              expandedAnswerIds={expandedAnswerIds}
              copiedAnswerId={copiedAnswerId}
              onToggleAnswer={handleToggleAnswer}
              onCopyAnswer={(answerId, text) => {
                void handleCopyAnswer(answerId, text)
              }}
            />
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
            <CardDescription>Проверка соединения с API.</CardDescription>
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
                <p className="font-medium text-destructive-text">
                  Не удалось получить статус API.
                </p>
                <p className="text-muted-foreground">
                  {healthState.message}. Проверьте соединение и обновите страницу.
                </p>
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </main>
  )
}
