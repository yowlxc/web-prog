import assert from 'node:assert/strict'
import { Readable, Writable } from 'node:stream'
import { test } from 'node:test'
import { parseCsv, streamCsv } from '../src/csv.js'

export const header = 'isu,fio,group,dormNumber,roomNumber,dateInDorm,isForeign,notes'
const data = '100001,Иванов Иван,P1234,1,101,2024-09-01,true,'
const input = (...text) => Readable.from(text.map(chunk => Buffer.from(chunk)))

test('UTF-8 BOM, escaped quotes, comma, multiline notes and physical line numbers', async () => {
    const bytes = Buffer.from('\uFEFF' + header + '\r\n' + data + '"Привет, ""студент""\r\nстрока 2"\r\n'
        + data.replace('100001', '100002'))
    const records = await parseCsv(Readable.from([...bytes].map(byte => Buffer.from([byte]))))
    assert.deepEqual(records.map(row => row.line), [2, 4])
    assert.equal(records[0].student.notes, 'Привет, "студент"\r\nстрока 2')
    assert.equal(records[1].student.notes, '')
})

test('malformed structure, missing fields, invalid date and mismatched duplicates are rejected', async () => {
    const cases = [
        [header + '\n' + data + '"unclosed', /структура CSV/],
        ['wrong\n', /строка 1.*заголовки/],
        [header + '\n' + data + ',extra', /строка 2.*100001.*число полей/],
        [header + '\n' + data.replace('true', ''), /строка 2.*100001.*isForeign/],
        [header + '\n' + data.replace('2024-09-01', '2025-02-29'), /строка 2.*100001.*календарная/],
        [header + '\n' + data + 'A\n' + data + 'B', /строка 3.*100001.*строке 2/]
    ]
    for (const [source, expected] of cases) await assert.rejects(parseCsv(input(source)), expected)
    await assert.rejects(parseCsv(Readable.from([Buffer.from([255])])), /UTF-8/)
})

test('identical duplicates retain their row count and optional notes can be absent', async () => {
    const rows = await parseCsv(input(header.replace(',notes', '') + '\n', data.slice(0, -1) + '\n', data.slice(0, -1)))
    assert.equal(rows.length, 2)
    assert.deepEqual(rows[0].student, rows[1].student)
    assert.equal(rows[1].student.notes, '')
})

test('export round-trip preserves boolean, notes and empty output header', async () => {
    const original = await parseCsv(input(header + '\n' + data + '"one, ""two""\nthree"'))
    for (const records of [original, []]) {
        const chunks = []
        const source = new Response(records.map(row => JSON.stringify(row.student) + '\n').join('') + '{"end":true}\n')
        await streamCsv(source, new Writable({
            write(chunk, encoding, callback) {
                chunks.push(chunk)
                callback()
            }
        }))
        assert.deepEqual(await parseCsv(Readable.from(chunks)), records)
    }
})
