import { inflateSync } from 'node:zlib'
import { PDFDocument, PDFName, PDFRawStream } from 'pdf-lib'
import type { Config, Field } from 'payload'
import { expect, it } from 'vitest'
import { addressKeys, invoicesPlugin } from '../src/index.js'
import { renderInvoice } from '../src/pdf.js'

it('preserves the stored invoice and counter schema', () => {
  const base = { collections: [{ slug: 'orders', fields: [] }, { slug: 'refunds', fields: [] }] } as unknown as Config
  const collections = invoicesPlugin({ refundsSlug: 'refunds' })(base).collections!
  const invoice = collections.find(c => c.slug === 'invoices')!
  const counters = collections.find(c => c.slug === 'invoice-counters')!
  const find = (name: string) => invoice.fields.find(f => 'name' in f && f.name === name)
  for (const name of ['year','sequence','total']) expect(find(name)).toMatchObject({ type: 'number', required: true })
  for (const name of ['decimals','net','taxRate','tax']) expect(find(name)?.type).toBe('number')
  for (const name of ['orderReference','creditedNumber','currency','voidReason']) expect(find(name)?.type).toBe('text')
  for (const name of ['dueAt','voidedAt']) expect(find(name)?.type).toBe('date')
  for (const name of ['notes','footer']) expect(find(name)?.type).toBe('textarea')
  expect(find('issuedAt')).toMatchObject({ type: 'date', required: true, index: true })
  expect(find('series')).toMatchObject({ type: 'text', required: true })
  expect(find('number')).toMatchObject({ type: 'text', required: true, unique: true, index: true })
  expect(find('kind')).toMatchObject({ type: 'select', required: true, options: ['invoice','credit-note'] })
  for (const [name, slug] of [['order','orders'],['refund','refunds'],['creditedInvoice','invoices']] as const)
    expect(find(name)).toMatchObject({ type: 'relationship', relationTo: slug })
  for (const group of ['seller','buyer'])
    expect(find(group)).toMatchObject({ type: 'group', fields: addressKeys.map(name => ({ name, type: 'text' })) })
  const lines = find('lines')
  expect(lines?.type).toBe('array')
  if (lines?.type !== 'array') throw new Error('Expected invoice rows')
  const fields = (list: Field[]) => list.map(f => ['name' in f && f.name, f.type])
  expect(fields(lines.fields)).toEqual([['description','text'],['sku','text'],['quantity','number'],
    ['unitPrice','number'],['lineTotal','number'],['product','text'],['variant','text']])
  expect(lines.fields[0]).toMatchObject({ required: true })
  expect(fields(counters.fields)).toEqual([['key','text'],['series','text'],['year','number'],['next','number']])
  expect(counters.fields[0]).toMatchObject({ unique: true, index: true })
})

it('prints stored values, wraps long rows and replaces unencodable glyphs', async () => {
  const pdf = await PDFDocument.load(await renderInvoice({
    kind: 'invoice', number: 'S-2027-00005', issuedAt: '2027-01-02', dueAt: '2027-02-02',
    seller: { name: 'Kiln', taxNumber: 'Tax-17' }, buyer: { city: 'Mesa' },
    lines: [{ description: 'Clay bowl 🥣', sku: 'CB', quantity: 2, unitPrice: 150, lineTotal: 300 }],
    net: 250, tax: 50, taxRate: 20, total: 300, currency: 'USD', decimals: 2,
    notes: 'Handle carefully\n' + 'x'.repeat(7000), footer: 'Thank you',
  }))
  expect(pdf.getPageCount()).toBeGreaterThan(1)
  const text = pageText(pdf)
  for (const value of ['S-2027-00005','2027-01-02','2027-02-02','Kiln','Tax-17','Mesa','Clay bowl ?','CB',
    '2 x 1.50 USD','Net 2.50 USD','Tax (20%) 0.50 USD','Total 3.00 USD','Handle carefully','Thank you'])
    expect(text).toContain(value)
})

it.each([['JPY', 0, '1234 JPY'], ['KWD', 3, '1.234 KWD']] as const)(
  'prints %s minor units', async (currency, decimals, expected) => {
    const pdf = await PDFDocument.load(await renderInvoice({
      kind: 'invoice', number: 'INV-1', issuedAt: '2027-01-02', lines: [], seller: {}, buyer: {},
      net: 1234, tax: 0, taxRate: 0, total: 1234, currency, decimals,
    }))
    expect(pageText(pdf)).toContain('Total ' + expected)
  })

function pageText(pdf: PDFDocument) {
  // pdf-lib emits hex-encoded WinAnsi strings in Flate-compressed page content streams.
  const strings: string[] = []
  for (const [, stream] of pdf.context.enumerateIndirectObjects()) {
    if (!(stream instanceof PDFRawStream) || stream.dict.get(PDFName.of('Filter')) !== PDFName.of('FlateDecode')) continue
    for (const match of inflateSync(stream.getContents()).toString('latin1').matchAll(/<([0-9A-F]+)> Tj/gi))
      strings.push(Buffer.from(match[1]!, 'hex').toString('latin1'))
  }
  return strings.join('\n')
}
