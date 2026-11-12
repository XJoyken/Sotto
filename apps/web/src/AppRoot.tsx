import { useCallback, useEffect, useState } from "react"

import { App } from "@/App"
import { LoginPage } from "@/components/login-page"
import { SubscriptionsPage } from "@/components/subscriptions-page"
import { primaryButtonClass } from "@/components/ui/button-styles"
import type { AudioCapture } from "@/lib/audioCapture"
import {
  browserAuthClient,
  type AuthClient,
  type AuthUser,
} from "@/lib/auth"
import { navigate, safeLocalPath, usePathname } from "@/lib/router"
import type { SessionClient } from "@/lib/sessionClient"
import type { WakeLockManager } from "@/lib/wakeLock"

type AppRootProps = {
  authClient?: AuthClient
  createSessionClient?: () => SessionClient
  createAudioCapture?: () => AudioCapture
  createWakeLock?: () => WakeLockManager
}

type AuthState =
  | { status: "loading" }
  | { status: "anonymous"; googleAvailable: boolean }
  | {
      status: "authenticated"
      user: AuthUser
      googleAvailable: boolean
    }
  | { status: "error"; message: string }

function AuthLoading() {
  return (
    <main className="safe-page min-h-dvh bg-background">
      <div className="mx-auto flex min-h-[calc(100dvh-5rem)] w-full max-w-xl flex-col items-center justify-center gap-4">
        <span className="inline-flex items-center gap-2 text-sm font-medium text-foreground">
          <span aria-hidden="true" className="h-2.5 w-2.5 rounded-full bg-primary" />
          Sotto
        </span>
        <p role="status" className="text-sm text-muted-foreground">
          Загружаем аккаунт…
        </p>
      </div>
    </main>
  )
}

type AuthErrorProps = {
  message: string
  onRetry: () => void
}

function AuthError({ message, onRetry }: AuthErrorProps) {
  return (
    <main className="safe-page min-h-dvh bg-background">
      <div className="mx-auto flex min-h-[calc(100dvh-5rem)] w-full max-w-xl flex-col justify-center gap-4">
        <div className="space-y-2">
          <h1 className="text-3xl font-semibold tracking-tight">
            Не удалось открыть Sotto
          </h1>
          <p role="alert" className="text-pretty text-muted-foreground">
            {message}
          </p>
        </div>
        <button type="button" onClick={onRetry} className={primaryButtonClass}>
          Повторить
        </button>
      </div>
    </main>
  )
}

export function AppRoot({
  authClient = browserAuthClient,
  createSessionClient,
  createAudioCapture,
  createWakeLock,
}: AppRootProps) {
  const pathname = usePathname()
  const [auth, setAuth] = useState<AuthState>({ status: "loading" })
  const [reloadKey, setReloadKey] = useState(0)
  const error = new URLSearchParams(window.location.search).get("error")
  const nextPath = safeLocalPath(
    new URLSearchParams(window.location.search).get("next"),
  )

  useEffect(() => {
    let cancelled = false

    async function load() {
      try {
        const [user, config] = await Promise.all([
          authClient.fetchCurrentUser(),
          authClient.fetchConfig().catch(() => ({ google: false })),
        ])
        if (cancelled) {
          return
        }
        if (user !== null) {
          setAuth({
            status: "authenticated",
            user,
            googleAvailable: config.google,
          })
          return
        }
        setAuth({ status: "anonymous", googleAvailable: config.google })
      } catch (caught) {
        if (!cancelled) {
          setAuth({
            status: "error",
            message:
              caught instanceof Error
                ? caught.message
                : "Не удалось проверить вход. Попробуйте ещё раз.",
          })
        }
      }
    }

    void load()
    return () => {
      cancelled = true
    }
  }, [authClient, reloadKey])

  useEffect(() => {
    if (auth.status === "anonymous") {
      if (pathname !== "/login" && pathname !== "/subscriptions") {
        navigate("/login")
      }
      return
    }
    if (auth.status === "authenticated") {
      if (pathname === "/login") {
        navigate(nextPath ?? "/")
      } else if (pathname !== "/" && pathname !== "/subscriptions") {
        navigate("/")
      }
    }
  }, [auth.status, nextPath, pathname])

  const retry = useCallback(() => {
    setAuth({ status: "loading" })
    setReloadKey((key) => key + 1)
  }, [])

  async function handleLogout() {
    if (auth.status !== "authenticated") {
      return
    }
    await authClient.logout()
    setAuth({
      status: "anonymous",
      googleAvailable: auth.googleAvailable,
    })
    navigate("/login")
  }

  if (auth.status === "loading") {
    return <AuthLoading />
  }
  if (auth.status === "error") {
    return <AuthError message={auth.message} onRetry={retry} />
  }
  if (auth.status === "anonymous") {
    if (pathname === "/subscriptions") {
      return <SubscriptionsPage user={null} />
    }
    return (
      <LoginPage
        googleAvailable={auth.googleAvailable}
        nextPath={nextPath}
        error={error}
      />
    )
  }
  if (pathname === "/subscriptions") {
    return <SubscriptionsPage user={auth.user} onLogout={handleLogout} />
  }
  if (pathname === "/login") {
    return <AuthLoading />
  }
  return (
    <App
      createSessionClient={createSessionClient}
      createAudioCapture={createAudioCapture}
      createWakeLock={createWakeLock}
      user={auth.user}
      onLogout={handleLogout}
    />
  )
}
