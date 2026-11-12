import { useState } from "react"

import { AccountMenu } from "@/components/account-menu"
import { Link } from "@/components/link"
import { Badge } from "@/components/ui/badge"
import { secondaryButtonClass } from "@/components/ui/button-styles"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import type { AuthUser, Tariff } from "@/lib/auth"
import { navigate } from "@/lib/router"

type Plan = {
  id: Tariff
  name: string
  description: string
  features: string[]
  durations: number[]
}

const PLANS: Plan[] = [
  {
    id: "free",
    name: "Free",
    description: "Текущие возможности пилота.",
    features: [
      "Лекционный экран и стенограмма",
      "Материалы и история ответов",
      "Ограничения пилота",
    ],
    durations: [],
  },
  {
    id: "pro",
    name: "Pro",
    description: "Для активных студентов.",
    features: [
      "Всё, что входит в Free",
      "Больше лекций и материалов",
      "Приоритетный доступ к новым функциям",
    ],
    durations: [1, 7, 14, 30],
  },
  {
    id: "team",
    name: "Team",
    description: "Несколько человек, у каждого своя независимая подписка Pro.",
    features: [
      "Независимые подписки Pro",
      "Для друзей и небольшой группы",
      "Условия обсуждаются",
    ],
    durations: [7, 14, 30],
  },
  {
    id: "group",
    name: "Group",
    description: "Одна лекция для нескольких людей, ответы приходят каждому.",
    features: [
      "Общая лекция",
      "Ответы каждому участнику",
      "Общие материалы и история",
      "Условия обсуждаются",
    ],
    durations: [7, 14, 30],
  },
]

function durationLabel(days: number): string {
  const last = days % 10
  const lastTwo = days % 100
  if (last === 1 && lastTwo !== 11) {
    return `${days} день`
  }
  if ([2, 3, 4].includes(last) && ![12, 13, 14].includes(lastTwo)) {
    return `${days} дня`
  }
  return `${days} дней`
}

type TariffCardProps = {
  plan: Plan
  current: boolean
  onCheckout: (plan: Plan, duration: number) => void
}

function TariffCard({ plan, current, onCheckout }: TariffCardProps) {
  const defaultDuration = plan.durations.includes(7)
    ? 7
    : (plan.durations[0] ?? 0)
  const [duration, setDuration] = useState(defaultDuration)
  const hasDurations = plan.durations.length > 0

  return (
    <Card data-testid={`tariff-${plan.id}`}>
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle>{plan.name}</CardTitle>
          {current ? (
            <Badge>Текущий</Badge>
          ) : hasDurations ? (
            <Badge variant="secondary">Скоро</Badge>
          ) : null}
        </div>
        <CardDescription>{plan.description}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {hasDurations && (
          <label className="block space-y-1 text-sm">
            <span className="font-medium">Срок подписки</span>
            <select
              value={duration}
              onChange={(event) => setDuration(Number(event.target.value))}
              className="min-h-11 w-full rounded-md border border-border bg-background px-3 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
            >
              {plan.durations.map((days) => (
                <option key={days} value={days}>
                  {durationLabel(days)}
                </option>
              ))}
            </select>
          </label>
        )}

        <ul className="space-y-2 text-sm">
          {plan.features.map((feature) => (
            <li key={feature} className="flex gap-2">
              <span
                aria-hidden="true"
                className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-primary"
              />
              <span className="text-muted-foreground">{feature}</span>
            </li>
          ))}
        </ul>

        {hasDurations ? (
          <button
            type="button"
            onClick={() => onCheckout(plan, duration)}
            className={`${secondaryButtonClass} w-full`}
          >
            {current ? "Продлить" : "Перейти к оплате"}
          </button>
        ) : (
          <p className="text-xs text-muted-foreground">
            Доступен всем участникам пилота.
          </p>
        )}
      </CardContent>
    </Card>
  )
}

type SubscriptionsPageProps = {
  user: AuthUser | null
  onLogout?: () => Promise<void> | void
}

export function SubscriptionsPage({ user, onLogout }: SubscriptionsPageProps) {
  const [notice, setNotice] = useState<string | null>(null)

  function handleCheckout(plan: Plan, duration: number) {
    if (user === null) {
      navigate("/login?next=%2Fsubscriptions")
      return
    }
    setNotice(
      `Оплата тарифа ${plan.name} на ${durationLabel(duration)} появится позже. Цены и условия ещё обсуждаются.`,
    )
  }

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
          {user !== null ? (
            <AccountMenu user={user} onLogout={onLogout ?? (() => undefined)} />
          ) : (
            <Link
              href="/login?next=/subscriptions"
              className="inline-flex min-h-11 items-center justify-center rounded-md px-2 text-sm font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
            >
              Войти
            </Link>
          )}
        </header>

        <div className="space-y-2">
          <h1 className="text-3xl font-semibold tracking-tight sm:text-4xl">
            Тарифы
          </h1>
          <p className="text-pretty text-muted-foreground">
            Четыре тарифа для пилота. Цены и условия ещё обсуждаются, пока всё
            бесплатно. Названия тарифов остаются английскими.
          </p>
          {user !== null && (
            <Link
              href="/"
              className="inline-flex min-h-11 items-center rounded-md text-sm font-medium text-primary-bright underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
            >
              К лекции
            </Link>
          )}
        </div>

        {notice !== null && (
          <p
            role="status"
            className="rounded-md border border-info/30 bg-info/10 px-3 py-2 text-sm text-info"
          >
            {notice}
          </p>
        )}

        <div className="grid gap-4 sm:grid-cols-2">
          {PLANS.map((plan) => (
            <TariffCard
              key={plan.id}
              plan={plan}
              current={user?.tariff === plan.id}
              onCheckout={handleCheckout}
            />
          ))}
        </div>
      </div>
    </main>
  )
}
