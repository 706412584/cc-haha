/**
 * `node:sqlite` shim — exposes the DatabaseSync surface the vendored dsh-purge
 * red team store expects on top of Bun's built-in `bun:sqlite`.
 *
 * The cc-haha CLI runs on Bun, which has no `node:sqlite` module. Only the
 * methods the vendored store uses exist here: `exec`, `prepare(...).all/get/run/iterate`,
 * `close`. Statements are bun:sqlite prepared statements, whose positional
 * binding and `{ changes, lastInsertRowid }` result shape match node:sqlite.
 */
import { Database } from 'bun:sqlite'

export class DatabaseSync {
  constructor(path) {
    this.db = new Database(path)
    /* The fact store on disk is shared across CLI processes (one per redteam
       session). bun:sqlite has no busy timeout by default, so a second session
       writing the same engagement db fails immediately with "database is
       locked". Wait up to 5s instead. */
    this.db.exec('PRAGMA busy_timeout = 5000')
  }

  exec(sql) {
    this.db.exec(sql)
  }

  prepare(sql) {
    const stmt = this.db.prepare(sql)
    return {
      all: (...args) => stmt.all(...args),
      /* node:sqlite's StatementSync.get() returns undefined when no row
         matches; bun:sqlite returns null. The vendored store checks
         `row === undefined` in several places (e.g. savePoc's `created` flag),
         so normalize to node:sqlite's behavior. */
      get: (...args) => {
        const row = stmt.get(...args)
        return row === null ? undefined : row
      },
      run: (...args) => stmt.run(...args),
      iterate: (...args) => stmt.iterate(...args),
    }
  }

  close() {
    this.db.close()
  }
}
