import type { ClientEvent, ServerEvent } from "@/lib/contracts"
import type { ConnectionStatus, SessionClient } from "@/lib/sessionClient"

/** In-memory SessionClient used by UI tests; it never opens a socket. */
export class FakeSessionClient implements SessionClient {
  readonly sentEvents: ClientEvent[] = []
  readonly sentAudio: ArrayBuffer[] = []
  connectCalls = 0
  disconnectCalls = 0

  private status: ConnectionStatus = "idle"
  private readonly serverListeners = new Set<(event: ServerEvent) => void>()
  private readonly statusListeners = new Set<(status: ConnectionStatus) => void>()

  connect(): void {
    this.connectCalls += 1
    this.setStatus("connecting")
  }

  disconnect(): void {
    this.disconnectCalls += 1
    this.setStatus("closed")
  }

  send(event: ClientEvent): void {
    this.sentEvents.push(event)
  }

  sendAudio(frame: ArrayBuffer): void {
    this.sentAudio.push(frame)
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

  emit(event: ServerEvent): void {
    for (const listener of this.serverListeners) {
      listener(event)
    }
  }

  setStatus(status: ConnectionStatus): void {
    this.status = status
    for (const listener of this.statusListeners) {
      listener(status)
    }
  }
}
