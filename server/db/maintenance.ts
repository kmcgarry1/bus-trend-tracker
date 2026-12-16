interface MaintenanceDatabase {
  query(
    queryText: string,
    values?: unknown[],
  ): Promise<{ rows: Array<Record<string, unknown>> }>
}

export const defaultDatabaseStorageBudgetBytes = 400_000_000

const warningThreshold = 0.8
const detailRetentionDays = 30
const summaryRetentionDays = 365

export async function maintainDatabase({
  database,
  now = () => new Date(),
  storageBudgetBytes = resolveDatabaseStorageBudget(),
}: {
  database: MaintenanceDatabase
  now?: () => Date
  storageBudgetBytes?: number
}) {
  if (!Number.isSafeInteger(storageBudgetBytes) || storageBudgetBytes <= 0) {
    throw new RangeError('Database storage budget must be a positive safe integer')
  }

  const timestamp = now()
  if (!Number.isFinite(timestamp.getTime())) {
    throw new TypeError('Maintenance timestamp must be valid')
  }
  const timestampIso = timestamp.toISOString()
  const detailCutoff = new Date(
    timestamp.getTime() - detailRetentionDays * 24 * 60 * 60 * 1000,
  ).toISOString()
  const summaryCutoff = new Date(
    timestamp.getTime() - summaryRetentionDays * 24 * 60 * 60 * 1000,
  ).toISOString()

  const stops = await database.query(
    `INSERT INTO daily_stop_summaries (
      service_date, stop_id, route_id, sample_count, delayed_count,
      average_delay_seconds, p90_delay_seconds
    )
    SELECT
      (observed_at AT TIME ZONE 'Europe/Dublin')::date,
      stop_id,
      COALESCE(route_id, ''),
      COUNT(*)::integer,
      COUNT(*) FILTER (WHERE delay_seconds > 0)::integer,
      AVG(delay_seconds),
      percentile_disc(0.9) WITHIN GROUP (ORDER BY delay_seconds)
        FILTER (WHERE delay_seconds IS NOT NULL)
    FROM stop_arrivals
    WHERE (observed_at AT TIME ZONE 'Europe/Dublin')::date <
      ($1::timestamptz AT TIME ZONE 'Europe/Dublin')::date
    GROUP BY 1, stop_id, COALESCE(route_id, '')
    ON CONFLICT (service_date, stop_id, route_id) DO NOTHING
    RETURNING service_date`,
    [timestampIso],
  )

  const buses = await database.query(
    `INSERT INTO daily_bus_summaries (
      service_date, vehicle_key, route_id, sample_count, average_speed_mps,
      average_delay_seconds, p90_delay_seconds
    )
    SELECT
      (observed_at AT TIME ZONE 'Europe/Dublin')::date,
      vehicle_key,
      COALESCE(MAX(route_id), ''),
      COUNT(*)::integer,
      AVG(speed_mps),
      AVG(schedule_deviation_seconds),
      percentile_disc(0.9) WITHIN GROUP (ORDER BY schedule_deviation_seconds)
        FILTER (WHERE schedule_deviation_seconds IS NOT NULL)
    FROM vehicle_observations
    WHERE observed_at IS NOT NULL
      AND (observed_at AT TIME ZONE 'Europe/Dublin')::date <
        ($1::timestamptz AT TIME ZONE 'Europe/Dublin')::date
    GROUP BY 1, vehicle_key
    ON CONFLICT (service_date, vehicle_key) DO NOTHING
    RETURNING service_date`,
    [timestampIso],
  )

  await database.query('DELETE FROM vehicle_observations WHERE observed_at < $1', [
    detailCutoff,
  ])
  await database.query('DELETE FROM stop_arrivals WHERE observed_at < $1', [detailCutoff])
  await database.query('DELETE FROM service_alerts WHERE retrieved_at < $1', [detailCutoff])
  await database.query('DELETE FROM ingestion_runs WHERE started_at < $1', [summaryCutoff])
  await database.query(
    'DELETE FROM daily_stop_summaries WHERE service_date < ($1::timestamptz AT TIME ZONE \'Europe/Dublin\')::date - $2::integer',
    [timestampIso, summaryRetentionDays],
  )
  await database.query(
    'DELETE FROM daily_bus_summaries WHERE service_date < ($1::timestamptz AT TIME ZONE \'Europe/Dublin\')::date - $2::integer',
    [timestampIso, summaryRetentionDays],
  )

  const databaseSize = await inspectDatabaseSize(database, storageBudgetBytes)
  return {
    summarizedStopGroups: stops.rows.length,
    summarizedBusGroups: buses.rows.length,
    detailCutoff,
    ...databaseSize,
  }
}

export async function inspectDatabaseSize(
  database: MaintenanceDatabase,
  storageBudgetBytes = resolveDatabaseStorageBudget(),
) {
  if (!Number.isSafeInteger(storageBudgetBytes) || storageBudgetBytes <= 0) {
    throw new RangeError('Database storage budget must be a positive safe integer')
  }
  const result = await database.query(
    'SELECT pg_database_size(current_database())::bigint AS size_bytes',
  )
  const sizeBytes = Number(result.rows[0]?.size_bytes)
  if (!Number.isSafeInteger(sizeBytes) || sizeBytes < 0) {
    throw new Error('Database returned an invalid storage size')
  }

  return {
    sizeBytes,
    storageBudgetBytes,
    usageRatio: sizeBytes / storageBudgetBytes,
    warning: sizeBytes >= storageBudgetBytes * warningThreshold,
  }
}

export function resolveDatabaseStorageBudget(
  value = process.env.DATABASE_STORAGE_BUDGET_BYTES,
) {
  if (value === undefined || value.trim() === '') return defaultDatabaseStorageBudgetBytes
  const parsed = Number(value)
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new RangeError('DATABASE_STORAGE_BUDGET_BYTES must be a positive integer')
  }
  return parsed
}
