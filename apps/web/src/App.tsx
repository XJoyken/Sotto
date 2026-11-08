import { useEffect, useState } from "react"

import { Badge } from "@/components/ui/badge"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"

type HealthResponse = {
  status: string
  version: string
}

type HealthState =
  | { kind: "loading" }
  | { kind: "ready"; health: HealthResponse }
  | { kind: "error"; message: string }

export function App() {
  const [state, setState] = useState<HealthState>({ kind: "loading" })

  useEffect(() => {
    const controller = new AbortController()

    async function loadHealth() {
      try {
        const response = await fetch("/api/health", { signal: controller.signal })
        if (!response.ok) {
          throw new Error(`API ответил с кодом ${response.status}`)
        }
        const health = (await response.json()) as HealthResponse
        setState({ kind: "ready", health })
      } catch (error) {
        if (controller.signal.aborted) {
          return
        }
        setState({
          kind: "error",
          message: error instanceof Error ? error.message : "Неизвестная ошибка",
        })
      }
    }

    void loadHealth()

    return () => controller.abort()
  }, [])

  return (
    <main className="min-h-dvh bg-background px-4 py-10 sm:py-16">
      <div className="mx-auto flex w-full max-w-xl flex-col gap-6">
        <header className="space-y-2">
          <p className="text-sm font-semibold uppercase tracking-widest text-muted-foreground">
            Sotto
          </p>
          <h1 className="text-3xl font-semibold tracking-tight">Ассистент на паре</h1>
          <p className="text-muted-foreground">
            Каркас приложения готов. Здесь появятся стенограмма лекции и ответы на вопросы.
          </p>
        </header>

        <Card>
          <CardHeader>
            <CardTitle className="flex flex-wrap items-center justify-between gap-3">
              <span>Статус API</span>
              {state.kind === "loading" && <Badge variant="secondary">проверяем…</Badge>}
              {state.kind === "ready" && <Badge>работает</Badge>}
              {state.kind === "error" && <Badge variant="destructive">недоступен</Badge>}
            </CardTitle>
            <CardDescription>FastAPI health-check через прокси Vite.</CardDescription>
          </CardHeader>
          <CardContent aria-live="polite">
            {state.kind === "loading" && (
              <p className="text-sm text-muted-foreground">Проверяем соединение с API…</p>
            )}
            {state.kind === "ready" && (
              <p className="text-sm text-muted-foreground">
                Версия API: {state.health.version}
              </p>
            )}
            {state.kind === "error" && (
              <div className="space-y-1 text-sm">
                <p className="font-medium text-destructive">
                  Не удалось получить статус API.
                </p>
                <p className="text-muted-foreground">
                  {state.message}. Убедитесь, что API запущен командой{" "}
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
