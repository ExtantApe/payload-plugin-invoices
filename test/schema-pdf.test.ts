import type { Config, Field } from 'payload'
import { expect, it } from 'vitest'
import { addressKeys, invoicesPlugin } from '../src/index.js'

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
