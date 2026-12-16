import { Pool } from '@neondatabase/serverless'

let sharedPool: Pool | undefined

export function getDatabasePool(env: Readonly<Record<string, string | undefined>> = process.env) {
  const connectionString = env.DATABASE_URL?.trim()
  if (!connectionString) throw new Error('DATABASE_URL is required for database access')

  sharedPool ??= new Pool({
    connectionString,
    max: 2,
    idleTimeoutMillis: 10_000,
    connectionTimeoutMillis: 5_000,
  })

  return sharedPool
}
