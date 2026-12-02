import { randomUUID } from 'node:crypto'
import { parseCsv, streamCsv } from './csv.js'
import { maxUploadBytes } from './config.js'
import { HttpError } from './http.js'

export function createJobs(db, java, notify) {

    const find = db.prepare('SELECT * FROM imports WHERE id=? AND owner=?')
    const update = db.prepare('UPDATE imports SET status=?, rows=?, result=?, message=? WHERE id=?')
    const active = new Map()
    const activeExports = new Set()

    db.exec("UPDATE imports SET status='created' WHERE status='uploading'; UPDATE exports SET status='created' WHERE status='downloading'")

    function owned(id, owner) {
        const row = find.get(id, owner)
        if (!row) throw new HttpError(404, 'Задание не найдено')
        return row
    }

    function view(row) {
        return { jobId: row.id, status: row.status, priority: Boolean(row.priority),
            result: row.result ? JSON.parse(row.result) : null, message: row.message }
    }

    function change(row, status, { rows = null, result = null, message = null } = {}) {

        update.run(status, rows, result && JSON.stringify(result), message, row.id)
        const state = view({
                ...row,
                status, 
                result: result && JSON.stringify(result), 
                message 
            })
        const type = result ? 'import.completed'
            : ['rejected', 'error'].includes(status) ? 'import.failed' : 'import.progress'
        notify(row.owner, type, state)

        return state
    }

    async function finalize(row, token) {
        const rows = JSON.parse(row.rows)
        try {
            const result = await java.applyImport(row.id, token, rows)
            return change(row, result.conflicts.length ? 'completed_with_conflicts' : 'completed', { result })
        } catch (error) {
            if (error.status === 422 || error.status === 400) {
                const message = error.message.startsWith('Конфликт данных')
                    ? error.message : 'Конфликт данных: ' + error.message
                return change(row, 'rejected', { message })
            }
            if (error.status === 404 || error.status === 409) {
                return change(row, 'error', { message: error.message })
            }
            if (error.status === 503) {
                update.run('applying', row.rows, null, error.message, row.id)
                notify(row.owner, 'import.failed', { ...view(row), message: error.message })
            }
            // The Java transaction might already be committed. Keep these rows for a safe retry.
            throw error
        }
    }

    function run(id, work) {
        const promise = Promise.resolve().then(work).finally(() => active.delete(id))
        active.set(id, promise)
        return promise
    }

    return {
        async start(owner, token, priority) {
            const id = randomUUID()
            await java.beginImport(id, token, priority)
            db.prepare('INSERT INTO imports (id,owner,priority,status) VALUES (?,?,?,?)')
                .run(id, owner, Number(priority), 'created')
            return view(owned(id, owner))
        },

        status(id, owner) {
            return view(owned(id, owner))
        },

        async upload(id, owner, token, request) {
            const row = owned(id, owner)
            if (active.has(id)) throw new HttpError(409, 'Задание уже выполняется')
            if (row.status === 'applying') return run(id, () => finalize(row, token))
            if (row.status !== 'created') return view(row)

            return run(id, async () => {
                change(row, 'uploading')
                let rows
                let last = 0
                try {
                    const total = Number(request.headers['content-length'])
                    if (total > maxUploadBytes) throw new HttpError(413, 'Конфликт данных: размер CSV превышает 10 МиБ')
                    rows = await parseCsv(request, bytes => {
                        if (Date.now() - last < 250) return
                        last = Date.now()
                        notify(owner, 'import.progress', { jobId: id, status: 'uploading',
                            bytes, total: Number.isFinite(total) ? total : null })
                    })
                } catch (error) {
                    if (error.status === 422 || error.status === 413) {
                        return change(row, 'rejected', { message: error.message })
                    }
                    change(row, 'created')
                    throw new HttpError(400, 'Загрузка прервалась. Повторите отправку файла')
                }
                notify(owner, 'import.progress', { jobId: id, status: 'checking', count: rows.length })
                const payload = JSON.stringify(rows)
                change(row, 'applying', { rows: payload })
                return finalize({ ...row, rows: payload }, token)
            })
        },

        async retry(id, owner, token) {
            const row = owned(id, owner)
            if (active.has(id)) return active.get(id)
            if (row.status !== 'applying') return view(row)
            return run(id, () => finalize(row, token))
        },

        startExport(owner) {
            const id = randomUUID()
            db.prepare('INSERT INTO exports VALUES (?,?,?)').run(id, owner, 'created')
            return { jobId: id }
        },

        async download(id, owner, token, destination) {
            const job = db.prepare('SELECT * FROM exports WHERE id=? AND owner=?').get(id, owner)

            if (!job) throw new HttpError(404, 'Задание не найдено')
            if (activeExports.has(id)) throw new HttpError(409, 'Экспорт уже выполняется')
            activeExports.add(id)
        
            const mark = db.prepare('UPDATE exports SET status=? WHERE id=?')
            try {
                mark.run('downloading', id)
                const snapshot = await java.exportSnapshot(token)
                destination.statusCode = 200
                destination.setHeader('Content-Type', 'text/csv; charset=utf-8')
                destination.setHeader('Content-Disposition', 'attachment; filename="students.csv"')
                destination.setHeader('Cache-Control', 'no-store')
                await streamCsv(snapshot, destination)
                mark.run('completed', id)
            } catch (error) {
                mark.run('error', id)
                throw error
            } finally {
                activeExports.delete(id)
            }
        }
    }
}
