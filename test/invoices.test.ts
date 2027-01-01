import { expect, it } from 'vitest'
import type { CollectionConfig, Config, Field } from 'payload'
import { invoicesPlugin } from '../src/index.js'

const named = (slug: string, fields: Field[] = []): CollectionConfig => ({ slug, fields })

it('installs only after orders and preserves the input config', () => {
  const absent = { collections: [] } as unknown as Config
  expect(invoicesPlugin()(absent)).toBe(absent)
  const base = { collections: [named('orders')] } as unknown as Config
  const config = invoicesPlugin({ refundsSlug: 'missing' })(base)
  expect(base.collections).toHaveLength(1)
  expect(config.collections?.map(c => c.slug)).toEqual(['orders','invoices','invoice-counters'])
  const invoice = config.collections![1]!
  const counter = config.collections![2]!
  const inputs = { req: {} } as never
  expect(invoice.access!.create!(inputs)).toBe(false)
  expect(invoice.access!.read!(inputs)).toBe(false)
  expect(counter.admin?.hidden).toBe(true)
  for (const access of Object.values(counter.access!)) expect(access(inputs)).toBe(false)
  expect(invoice.fields).toContainEqual(expect.objectContaining({ name: 'refund', type: 'text' }))
  function check(fields: Field[]) {
    for (const field of fields) {
      expect('access' in field && field.access?.update?.(inputs)).toBe(false)
      if ('fields' in field) check(field.fields)
    }
  }
  check(invoice.fields)
  const createAccess = () => true
  expect(invoicesPlugin({ createAccess })(base).collections![1]!.access!.create).toBe(createAccess)
})
