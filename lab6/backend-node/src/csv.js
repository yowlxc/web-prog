import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { parse } from 'csv-parse'
import { stringify } from 'csv-stringify'
import { maxRows, maxUploadBytes } from './config.js'
import { HttpError } from './http.js'

export const columns = ['isu', 'fio', 'group', 'dormNumber', 'roomNumber', 'dateInDorm', 'isForeign', 'notes']
const required = columns.slice(0, -1)

function conflict(line, reason, isu) {
    return new HttpError(422, 'Конфликт данных: строка ' + line
        + (isu ? ' (ИСУ ' + isu + ')' : '') + ': ' + reason)
}

function asStudent(fields, names, line) {
    const student = Object.fromEntries(names.map((name, index) => [name, fields[index]]))
    const { isu } = student
    if (fields.length !== names.length) throw conflict(line, 'неверное число полей', isu)
    for (const name of required) {
        if (!student[name]) throw conflict(line, 'обязательное поле ' + name, isu)
    }
    for (const name of ['isu', 'dormNumber', 'roomNumber']) {
        const value = student[name]
        if (!/^\d+$/.test(value) || Number(value) > 2147483647) {
            throw conflict(line, name + ' должно быть целым числом', isu)
        }
        student[name] = Number(value)
    }

    const date = student.dateInDorm
    const parsedDate = new Date(date + 'T00:00:00.000Z')
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(parsedDate.getTime())
        || parsedDate.toISOString().slice(0, 10) !== date) {
        throw conflict(line, 'dateInDorm: ожидается календарная дата ГГГГ-ММ-ДД', isu)
    }

    if (!['true', 'false'].includes(student.isForeign)) {
        throw conflict(line, 'isForeign: ожидается true или false', isu)
    }
    student.isForeign = student.isForeign === 'true'
    student.notes ??= ''
    return Object.fromEntries(columns.map(name => [name, student[name]]))
}

export async function parseCsv(readable, onBytes = () => {}) {
    let bytes = 0
    let previousLine = 0
    let names = null
    const records = []
    const unique = new Map()
    const decoder = new TextDecoder('utf-8', { fatal: true })
    const parser = parse({
        bom: true, raw: true, relax_column_count: true, max_record_size: 16_384,
        on_record({ record, raw }) {
            const line = previousLine + 1
            previousLine += raw.match(/\r\n|\r|\n/g)?.length || 0
            if (!names) {
                names = record
                if (new Set(names).size !== names.length || names.some(name => !columns.includes(name))
                    || required.some(name => !names.includes(name))) {
                    throw conflict(line, 'неверные заголовки CSV')
                }
                return null
            }
            if (records.length >= maxRows) throw conflict(line, 'превышено число записей: ' + maxRows)
            const student = asStudent(record, names, line)
            const first = unique.get(student.isu)
            const signature = JSON.stringify(student)
            if (first && first.signature !== signature) {
                throw conflict(line, 'отличается от записи в строке ' + first.line, student.isu)
            }
            if (!first) unique.set(student.isu, { signature, line })
            records.push({ line, student })
            return null
        }
    })

    // Consume the HTTP body without destroying its socket on a validation error.
    const input = readable.iterator({ destroyOnReturn: false })
    try {
        await pipeline(
            async function* () {
                for await (const chunk of input) {
                    bytes += Buffer.byteLength(chunk)
                    if (bytes > maxUploadBytes) throw new HttpError(413, 'Конфликт данных: размер CSV превышает 10 МиБ')
                    onBytes(bytes)
                    yield decoder.decode(Buffer.from(chunk), { stream: true })
                }
                yield decoder.decode()
            },
            parser
        )
    } catch (error) {
        if (error instanceof HttpError) throw error
        if (error.code === 'ERR_ENCODING_INVALID_ENCODED_DATA') {
            throw conflict(previousLine + 1, 'файл должен быть в UTF-8')
        }
        if (error.code?.startsWith('CSV_')) {
            throw conflict(previousLine + 1, 'некорректная структура CSV',
                names && error.record?.[names.indexOf('isu')])
        }
        throw error
    }
    if (!names) throw conflict(1, 'нет заголовков CSV')
    return records
}

export async function streamCsv(response, destination) {
    const input = Readable.fromWeb(response.body)
    const lines = createInterface({ input, crlfDelay: Infinity })
    async function* students() {
        for await (const line of lines) {
            const record = JSON.parse(line)
            if (record.end === true) return
            yield record
        }
        throw new Error('Java не подтвердила завершение снимка')
    }
    const csv = stringify({
        header: true, bom: true, columns, record_delimiter: 'windows',
        cast: { boolean: value => String(value) }
    })
    try {
        await pipeline(Readable.from(students()), csv, destination)
    } finally {
        lines.close()
        input.destroy()
    }
}
