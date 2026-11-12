import { z } from "zod"

import { responseError } from "@/lib/http"

export const tariffSchema = z.enum(["free", "pro", "team", "group"])

export type Tariff = z.infer<typeof tariffSchema>

export const authUserSchema = z.object({
  id: z.string().min(1),
  email: z.string().min(1),
  name: z.string().nullable(),
  pictureUrl: z.string().nullable(),
  tariff: tariffSchema,
  subscriptionExpiresAt: z.string().nullable(),
  createdAt: z.string(),
})

export type AuthUser = z.infer<typeof authUserSchema>

export const authConfigSchema = z.object({
  google: z.boolean(),
})

export type AuthConfig = z.infer<typeof authConfigSchema>

export type AuthClient = {
  fetchCurrentUser: () => Promise<AuthUser | null>
  fetchConfig: () => Promise<AuthConfig>
  logout: () => Promise<void>
}

export const browserAuthClient: AuthClient = {
  async fetchCurrentUser() {
    const response = await fetch("/api/auth/me", {
      credentials: "same-origin",
    })
    if (response.status === 401) {
      return null
    }
    if (!response.ok) {
      throw new Error(
        await responseError(response, "Не удалось проверить вход."),
      )
    }
    const payload: unknown = await response.json()
    return payload === null ? null : authUserSchema.parse(payload)
  },

  async fetchConfig() {
    const response = await fetch("/api/auth/config", {
      credentials: "same-origin",
    })
    if (!response.ok) {
      throw new Error(
        await responseError(response, "Не удалось проверить вход через Google."),
      )
    }
    return authConfigSchema.parse(await response.json())
  },

  async logout() {
    const response = await fetch("/api/auth/logout", {
      method: "POST",
      credentials: "same-origin",
    })
    if (!response.ok) {
      throw new Error(await responseError(response, "Не удалось выйти."))
    }
  },
}
