export interface ApiRequest {
  method?: string
  query: Record<string, string | string[] | undefined>
}

export interface ApiResponse {
  status(code: number): ApiResponse
  setHeader(name: string, value: string): void
  json(body: unknown): void
}

export interface ApiDatabase {
  query(
    queryText: string,
    values?: unknown[],
  ): Promise<{ rows: Array<Record<string, unknown>> }>
}

export function timestampString(value: unknown): string | undefined {
  if (value instanceof Date && Number.isFinite(value.getTime())) return value.toISOString()
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) return undefined
  return new Date(value).toISOString()
}

export function requestParameter(
  value: string | string[] | undefined,
): string | undefined {
  return typeof value === 'string' ? value : undefined
}
