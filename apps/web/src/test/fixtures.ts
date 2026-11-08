import { readFileSync } from "node:fs"
import { resolve } from "node:path"

import { serverEventSchema, type ServerEvent } from "@/lib/contracts"

const contractsDir = resolve(process.cwd(), "../../contracts")

/** Load one shared server fixture so UI tests replay the real contract examples. */
export function loadServerFixture(name: string): ServerEvent {
  const payload: unknown = JSON.parse(
    readFileSync(resolve(contractsDir, "server", `${name}.json`), "utf8"),
  )
  return serverEventSchema.parse(payload)
}
