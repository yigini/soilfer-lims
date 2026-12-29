const fs = require('node:fs')
const path = require('node:path')
const { createRequire } = require('node:module')

async function createDatabase(serverDir, output) {
  const local = createRequire(path.resolve(serverDir, 'package.json'))
  const { bindMigrationAwareSqlAdapterFactory } = local('@prisma/driver-adapter-utils')
  const { PrismaBetterSqlite3 } = local('@prisma/adapter-better-sqlite3')
  const { SchemaEngine } = await import('@prisma/schema-engine-wasm')
  const schema = path.resolve(serverDir, 'prisma', 'schema.prisma')
  const content = fs.readFileSync(schema, 'utf8')
  const db = path.resolve(output)
  // Refuse existing databases, even a symlink.
  fs.closeSync(fs.openSync(db, 'wx', 0o600))
  const adapter = bindMigrationAwareSqlAdapterFactory(new PrismaBetterSqlite3({ url: 'file:' + db }))
  const engine = await SchemaEngine.new({ datamodels: [[schema, content]] }, () => {}, adapter)
  try {
    const result = await engine.schemaPush({
      force: false,
      schema: { files: [{ path: schema, content }] },
      filters: { externalTables: [], externalEnums: [] }
    })
    if (result.unexecutable.length || result.warnings.length || !result.executedSteps) throw Error(JSON.stringify(result))
    console.log('Created SQLite database with Prisma schema engine', result)
  } finally { engine.free() }
}
if (require.main === module) createDatabase(process.argv[2], process.argv[3]).then(() => process.exit(0), e => { console.error(e); process.exit(1) })
module.exports = createDatabase
