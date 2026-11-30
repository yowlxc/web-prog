import { DatabaseSync } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'

export function openStorage(directory) {
    mkdirSync(directory, { recursive: true })
    const db = new DatabaseSync(join(directory, 'realtime.sqlite'))
    db.exec(`
        PRAGMA journal_mode = WAL;
        PRAGMA synchronous = FULL;
        CREATE TABLE IF NOT EXISTS audit (
            event_id TEXT PRIMARY KEY,
            sequence INTEGER NOT NULL UNIQUE,
            payload TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS imports (
            id TEXT PRIMARY KEY,
            owner INTEGER NOT NULL,
            priority INTEGER NOT NULL,
            status TEXT NOT NULL,
            rows TEXT,
            result TEXT,
            message TEXT
        );
        CREATE TABLE IF NOT EXISTS exports (
            id TEXT PRIMARY KEY,
            owner INTEGER NOT NULL,
            status TEXT NOT NULL
        );
    `)
    return db
}

export function createAudit(db) {
    const insert = db.prepare('INSERT INTO audit VALUES (?, ?, ?) ON CONFLICT(event_id) DO NOTHING')
    const list = db.prepare('SELECT payload FROM audit WHERE sequence < ? ORDER BY sequence DESC LIMIT ?')

    return {
        append(event) {
            return insert.run(event.eventId, event.sequence, JSON.stringify(event)).changes === 1
        },
        page(before = Number.MAX_SAFE_INTEGER, size = 25) {
            const rows = list.all(before, size + 1).map(row => JSON.parse(row.payload))
            const hasMore = rows.length > size
            const items = rows.slice(0, size)
            return { items, next: hasMore ? items.at(-1).sequence : null }
        }
    }
}
