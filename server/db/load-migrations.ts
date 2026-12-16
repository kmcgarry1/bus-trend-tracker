import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { SqlMigration } from './migrations.ts'

export async function loadSqlMigrations() {
  const migrationsDirectory = fileURLToPath(new URL('../../db/migrations/', import.meta.url))
  const fileNames = (await readdir(migrationsDirectory))
    .filter((fileName) => fileName.endsWith('.sql'))
    .sort()
  return Promise.all(
    fileNames.map(async (fileName): Promise<SqlMigration> => ({
      version: fileName.slice(0, -'.sql'.length),
      contents: await readFile(join(migrationsDirectory, fileName), 'utf8'),
    })),
  )
}
