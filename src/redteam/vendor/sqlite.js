/**
 * `node:sqlite` shim — exposes the DatabaseSync surface the vendored dsh-purge
 * red team store expects on top of Bun's built-in `bun:sqlite`.
 *
 * The cc-haha CLI runs on Bun, which has no `node:sqlite` module. Only the
 * methods the vendored store uses exist here: `exec`, `prepare(...).all/get/run`,
 * `close`. Statements are bun:sqlite prepared statements, whose positional
 * binding and `{ changes, lastInsertRowid }` result shape match node:sqlite.
 */
import { Database } from 'bun:sqlite'

export class DatabaseSync {
  constructor(path) {
    this.db = new Database(path)
  }

  exec(sql) {
    this.db.exec(sql)
  }

  prepare(sql) {
    return this.db.prepare(sql)
  }

  close() {
    this.db.close()
  }
}
