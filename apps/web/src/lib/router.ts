import { useSyncExternalStore } from "react"

const NAVIGATE_EVENT = "sotto:navigate"

function subscribe(callback: () => void): () => void {
  window.addEventListener("popstate", callback)
  window.addEventListener(NAVIGATE_EVENT, callback)
  return () => {
    window.removeEventListener("popstate", callback)
    window.removeEventListener(NAVIGATE_EVENT, callback)
  }
}

export function usePathname(): string {
  return useSyncExternalStore(
    subscribe,
    () => window.location.pathname,
    () => "/",
  )
}

export function navigate(path: string): void {
  if (`${window.location.pathname}${window.location.search}` === path) {
    return
  }
  window.history.pushState({}, "", path)
  window.dispatchEvent(new Event(NAVIGATE_EVENT))
}

export function safeLocalPath(path: string | null): string | null {
  if (!path || !path.startsWith("/") || path.startsWith("//")) {
    return null
  }
  if (path.includes("\\")) {
    return null
  }
  try {
    const url = new URL(path, window.location.origin)
    if (url.origin !== window.location.origin) {
      return null
    }
    return `${url.pathname}${url.search}${url.hash}`
  } catch {
    return null
  }
}
