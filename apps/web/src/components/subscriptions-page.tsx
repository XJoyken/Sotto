import { Link } from "@/components/link"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import type { AuthUser } from "@/lib/auth"

type SubscriptionsPageProps = {
  user: AuthUser | null
}

export function SubscriptionsPage({ user }: SubscriptionsPageProps) {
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
          <Link
            href={user ? "/" : "/login?next=/subscriptions"}
            className="inline-flex min-h-11 items-center justify-center rounded-md px-2 text-sm font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
          >
            {user ? "К лекции" : "Войти"}
          </Link>
        </header>

        <div className="space-y-2">
          <h1 className="text-3xl font-semibold tracking-tight sm:text-4xl">
            Тарифы
          </h1>
          <p className="text-pretty text-muted-foreground">
            Страница тарифов скоро появится. Пока все возможности пилота
            бесплатны.
          </p>
        </div>

        <Card>
          <CardHeader>
            <CardTitle>Free, Pro, Team, Group</CardTitle>
          </CardHeader>
          <CardContent className="text-sm text-muted-foreground">
            Здесь будут описаны условия четырёх тарифов. Оплата пока не
            подключена.
          </CardContent>
        </Card>
      </div>
    </main>
  )
}
