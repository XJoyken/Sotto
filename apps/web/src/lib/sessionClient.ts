import {
  clientEventSchema,
  serverEventSchema,
  type ClientEvent,
  type ServerEvent,
} from "@/lib/contracts"

export type ConnectionStatus = "idle" | "connecting" | "open" | "closed" | "error"

/** Typed seam between the UI and the WebSocket transport. */
export interface SessionClient {
  connect(): void
  disconnect(): void
  send(event: ClientEvent): void
  sendAudio(frame: ArrayBuffer): void
  getStatus(): ConnectionStatus
  onServerEvent(listener: (event: ServerEvent) => void): () => void
  onStatusChange(listener: (status: ConnectionStatus) => void): () => void
}

export function defaultWebSocketUrl(): string {
  const protocol = window.location.protocol === "https:" ? "wss:" : "ws:"
  return `${protocol}//${window.location.host}/ws`
}

export class WebSocketSessionClient implements SessionClient {
  private socket: WebSocket | null = null
  private status: ConnectionStatus = "idle"
  private readonly serverListeners = new Set<(event: ServerEvent) => void>()
  private readonly statusListeners = new Set<(status: ConnectionStatus) => void>()

  constructor(
    private readonly url: string = defaultWebSocketUrl(),
    private readonly createSocket: (url: string) => WebSocket = (url) => new WebSocket(url),
  ) {}

  connect(): void {
    if (this.status === "connecting" || this.status === "open") {
      return
    }

    this.setStatus("connecting")
    const socket = this.createSocket(this.url)
    this.socket = socket

    socket.addEventListener("open", () => {
      if (this.socket !== socket) {
        return
      }
      this.setStatus("open")
    })

    socket.addEventListener("message", (event: MessageEvent) => {
      if (this.socket !== socket) {
        return
      }
      this.handleMessage(event.data)
    })

    socket.addEventListener("close", () => {
      if (this.socket !== socket) {
        return
      }
      this.socket = null
      this.setStatus("closed")
    })

    socket.addEventListener("error", () => {
      if (this.socket !== socket) {
        return
      }
      this.setStatus("error")
    })
  }

  disconnect(): void {
    const socket = this.socket
    this.socket = null
    if (socket !== null) {
      socket.close()
    }
    this.setStatus("closed")
  }

  send(event: ClientEvent): void {
    const payload = clientEventSchema.parse(event)
    if (this.socket === null || this.status !== "open") {
      throw new Error("WebSocket is not connected")
    }
    this.socket.send(JSON.stringify(payload))
  }

  sendAudio(frame: ArrayBuffer): void {
    if (this.socket === null || this.status !== "open") {
      throw new Error("WebSocket is not connected")
    }
    this.socket.send(frame)
  }

  getStatus(): ConnectionStatus {
    return this.status
  }

  onServerEvent(listener: (event: ServerEvent) => void): () => void {
    this.serverListeners.add(listener)
    return () => {
      this.serverListeners.delete(listener)
    }
  }

  onStatusChange(listener: (status: ConnectionStatus) => void): () => void {
    this.statusListeners.add(listener)
    return () => {
      this.statusListeners.delete(listener)
    }
  }

  private handleMessage(data: unknown): void {
    if (typeof data !== "string") {
      return
    }

    let payload: unknown
    try {
      payload = JSON.parse(data) as unknown
    } catch {
      return
    }

    const parsed = serverEventSchema.safeParse(payload)
    if (!parsed.success) {
      return
    }

    for (const listener of this.serverListeners) {
      listener(parsed.data)
    }
  }

  private setStatus(status: ConnectionStatus): void {
    if (this.status === status) {
      return
    }
    this.status = status
    for (const listener of this.statusListeners) {
      listener(status)
    }
  }
}
