import { useState } from "react"

import { Link } from "@/components/link"
import { focusRingClass } from "@/components/ui/button-styles"
import type { AuthUser } from "@/lib/auth"

type AccountMenuProps = {
  user: AuthUser
  onLogout: () => Promise<void> | void
}

function initials(name: string | null, email: string): string {
  const source = (name ?? email).trim()
  if (source === "") {
    return "?"
  }
  const parts = source.split(/\s+/u).filter(Boolean)
  const first = parts[0]?.[0] ?? ""
  const second = parts[1]?.[0] ?? ""
  const letters = `${first}${second}`.toLocaleUpperCase("ru-RU")
  return letters || source.slice(0, 2).toLocaleUpperCase("ru-RU")
}

export function AccountMenu({ user, onLogout }: AccountMenuProps) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const label = user.name?.trim() || user.email

  async function handleLogout() {
    if (busy) {
      return
    }
    setBusy(true)
    setError(null)
    try {
      await onLogout()
    } catch {
      setError("Не удалось выйти. Попробуйте ещё раз.")
      setBusy(false)
    }
  }

  return (
    <div className="relative flex min-w-0 items-center justify-end gap-1 sm:gap-2">
      <span
        className="hidden max-w-28 truncate text-sm text-muted-foreground md:inline"
        title={label}
      >
        {label}
      </span>
      {user.pictureUrl !== null ? (
        <img
          src={user.pictureUrl}
          alt=""
          className="h-8 w-8 shrink-0 rounded-full border border-border object-cover"
        />
      ) : (
        <span
          aria-hidden="true"
          className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-muted text-xs font-medium text-foreground"
        >
          {initials(user.name, user.email)}
        </span>
      )}
      <Link
        href="/subscriptions"
        className={`inline-flex min-h-11 items-center justify-center rounded-md px-2 text-sm font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground ${focusRingClass}`}
      >
        Тарифы
      </Link>
      <button
        type="button"
        onClick={() => void handleLogout()}
        disabled={busy}
        className={`inline-flex min-h-11 items-center justify-center rounded-md px-2 text-sm font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-50 ${focusRingClass}`}
      >
        {busy ? "Выходим…" : "Выйти"}
      </button>
      {error !== null && (
        <span
          role="alert"
          className="absolute right-0 top-full mt-1 whitespace-nowrap rounded-md border border-destructive/40 bg-destructive/10 px-2 py-1 text-xs text-destructive-text"
        >
          {error}
        </span>
      )}
    </div>
  )
}
