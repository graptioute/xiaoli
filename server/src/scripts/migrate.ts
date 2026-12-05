import {loadConfig} from '../config.ts'
import {createDb} from '../store/db.ts'
import {migrateToLatest} from '../store/migrator.ts'

const config = loadConfig()
const db = createDb(config.databaseMigrateUrl, 2)

try {
  const results = await migrateToLatest(db)
  if (results.length === 0) {
    console.log("[migrate] database is already up to date")
  } else {
    for (const item of results) {
      console.log(`[migrate] ${item.migrationName}: ${item.status}`)
    }
  }
} finally {
  await db.destroy()
}
