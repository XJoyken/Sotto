export async function responseError(
  response: Response,
  fallback = "Ошибка запроса",
): Promise<string> {
  try {
    const body = (await response.json()) as { detail?: string }
    return body.detail ?? `${fallback} (${response.status})`
  } catch {
    return `${fallback} (${response.status})`
  }
}
