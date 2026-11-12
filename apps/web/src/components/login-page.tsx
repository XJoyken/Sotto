import { GoogleIcon } from "@/components/icons"
import { Link } from "@/components/link"
import { Card, CardContent } from "@/components/ui/card"

type LoginPageProps = {
  googleAvailable: boolean
  nextPath: string | null
  error: string | null
}

function errorMessage(error: string | null, googleAvailable: boolean): string | null {
  if (error === "not_configured" || !googleAvailable) {
    return "Вход через Google временно недоступен. Попробуйте позже."
  }
  if (error === "oauth") {
    return "Не удалось войти через Google. Попробуйте ещё раз."
  }
  return null
}

export function LoginPage({
  googleAvailable,
  nextPath,
  error,
}: LoginPageProps) {
  const message = errorMessage(error, googleAvailable)
  const googleHref = nextPath
    ? `/api/auth/google/login?next=${encodeURIComponent(nextPath)}`
    : "/api/auth/google/login"

  return (
    <main className="safe-page min-h-dvh bg-background">
      <div className="mx-auto flex min-h-[calc(100dvh-5rem)] w-full max-w-xl flex-col justify-center gap-6">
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
            Вход в Sotto
          </h1>
          <p className="text-pretty text-muted-foreground">
            Войдите через Google, чтобы открыть лекционный экран и сохранить
            свои материалы в аккаунте.
          </p>
        </div>

        <Card>
          <CardContent className="space-y-4 p-6">
            {message !== null && (
              <p
                role="alert"
                className="rounded-md border border-warning/30 bg-warning/10 px-3 py-2 text-sm text-warning"
              >
                {message}
              </p>
            )}

            {googleAvailable ? (
              <a
                href={googleHref}
                className="inline-flex min-h-11 w-full items-center justify-center gap-3 rounded-md bg-white px-5 text-sm font-medium text-black transition-colors hover:bg-white/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
              >
                <GoogleIcon className="h-5 w-5" />
                Войти через Google
              </a>
            ) : (
              <span
                aria-disabled="true"
                className="inline-flex min-h-11 w-full cursor-not-allowed items-center justify-center gap-3 rounded-md border border-border bg-muted px-5 text-sm font-medium text-muted-foreground"
              >
                <GoogleIcon className="h-5 w-5 grayscale" />
                Войти через Google
              </span>
            )}

            <p className="text-xs text-muted-foreground">
              Первый вход создаёт аккаунт Sotto. Мы храним email, имя и аватар
              из Google.
            </p>

            <Link
              href="/subscriptions"
              className="inline-flex min-h-11 w-full items-center justify-center rounded-md text-sm font-medium text-primary-bright underline-offset-4 transition-colors hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
            >
              Посмотреть тарифы
            </Link>
          </CardContent>
        </Card>
      </div>
    </main>
  )
}
