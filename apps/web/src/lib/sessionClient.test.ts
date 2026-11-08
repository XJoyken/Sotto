import { describe, expect, it } from "vitest"

import type { ServerEvent } from "@/lib/contracts"

import { loadServerFixture } from "@/test/fixtures"
import { WebSocketSessionClient, type ConnectionStatus } from "./sessionClient"

type Listener = (event: Event | MessageEvent) => void

class FakeWebSocket {
  readonly sent: (string | ArrayBuffer)[] = []
  readonly listeners = new Map<string, Set<Listener>>()
  closed = false

  addEventListener(type: string, listener: Listener): void {
    const listeners = this.listeners.get(type) ?? new Set<Listener>()
    listeners.add(listener)
    this.listeners.set(type, listeners)
  }

  send(data: string | ArrayBuffer): void {
    this.sent.push(data)
  }

  close(): void {
    this.closed = true
    this.emitClose()
  }

  emitOpen(): void {
    this.dispatch("open", new Event("open"))
  }

  emitMessage(data: string): void {
    this.dispatch("message", new MessageEvent("message", { data }))
  }

  emitClose(): void {
    this.dispatch("close", new Event("close"))
  }

  private dispatch(type: string, event: Event | MessageEvent): void {
    for (const listener of this.listeners.get(type) ?? []) {
      listener(event)
    }
  }
}

function createClient(): { socket: FakeWebSocket; client: WebSocketSessionClient } {
  const socket = new FakeWebSocket()
  const client = new WebSocketSessionClient(
    "ws://example.test/ws",
    () => socket as unknown as WebSocket,
  )
  return { socket, client }
}

describe("WebSocketSessionClient", () => {
  it("connects, reports status changes, and sends typed client events", () => {
    const { socket, client } = createClient()
    const statuses: ConnectionStatus[] = []
    client.onStatusChange((status) => statuses.push(status))

    expect(client.getStatus()).toBe("idle")
    expect(() => client.send({ type: "session.stop" })).toThrow(/not connected/i)

    client.connect()
    expect(client.getStatus()).toBe("connecting")

    socket.emitOpen()
    expect(client.getStatus()).toBe("open")

    client.send({ type: "session.start", context: "Тема занятия" })
    expect(
      socket.sent
        .filter((payload): payload is string => typeof payload === "string")
        .map((payload) => JSON.parse(payload) as unknown),
    ).toEqual([{ type: "session.start", context: "Тема занятия" }])
    expect(statuses).toEqual(["connecting", "open"])
  })

  it("emits only server events that match the Zod contract", () => {
    const { socket, client } = createClient()
    const events: ServerEvent[] = []
    client.onServerEvent((event) => events.push(event))

    client.connect()
    socket.emitOpen()
    socket.emitMessage(JSON.stringify(loadServerFixture("session.started")))
    socket.emitMessage("{not json")
    socket.emitMessage(JSON.stringify({ type: "session.started" }))
    socket.emitMessage(JSON.stringify({ type: "unknown.event" }))

    expect(events).toHaveLength(1)
    expect(events[0]?.type).toBe("session.started")
  })

  it("reports a closed connection", () => {
    const { socket, client } = createClient()
    const statuses: ConnectionStatus[] = []
    client.onStatusChange((status) => statuses.push(status))

    client.connect()
    socket.emitOpen()
    socket.emitClose()

    expect(client.getStatus()).toBe("closed")
    expect(statuses).toEqual(["connecting", "open", "closed"])
  })

  it("sends audio frames as binary messages while connected", () => {
    const { socket, client } = createClient()
    client.connect()
    socket.emitOpen()

    const frame = new Uint8Array([1, 2, 3, 4]).buffer
    client.sendAudio(frame)

    expect(socket.sent.at(-1)).toBe(frame)
  })

  it("refuses to send audio before the socket is open", () => {
    const { client } = createClient()

    expect(() => client.sendAudio(new ArrayBuffer(2))).toThrow(/not connected/i)
  })
})
