import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { buildConfig, createLocalReq, getPayload, type CollectionConfig, type Config, type Field, type Payload } from 'payload'
import { mongooseAdapter } from '@payloadcms/db-mongodb'
import { MongoMemoryReplSet } from 'mongodb-memory-server'
import { PDFDocument } from 'pdf-lib'
import { addressKeys, InvoiceError, invoicesPlugin, issueCreditNote, issueInvoice, refusalCodes } from '../src/index.js'

const named = (slug: string, fields: Field[] = []): CollectionConfig => ({ slug, fields })
const currenciesConfig = { defaultCurrency: 'EUR', supportedCurrencies: [
  ...['EUR','USD','GBP','CAD'].map(code => ({ code, decimals: 2 })),
  { code: 'JPY', decimals: 0 }, { code: 'KWD', decimals: 3 },
].map(entry => ({ ...entry, label: entry.code, symbol: entry.code })) }
const orders = named('purchases', [
  { type: 'row', fields: [{ name: 'amount', type: 'number', admin: { components: {
    Field: { path: '/fixtures/Amount', clientProps: { currenciesConfig } },
  } } }] },
  { name: 'currency', type: 'text' },
  { name: 'items', type: 'json' },
  { name: 'transactions', type: 'json' },
  { name: 'shippingAddress', type: 'json' },
  { name: 'customerEmail', type: 'email' },
  { name: 'customer', type: 'relationship', relationTo: 'accounts' },
  { name: 'orderNumber', type: 'text' },
])
const collections = [orders, named('catalog', [{ name: 'title', type: 'text' }, { name: 'priceInEUR', type: 'number' }]),
  named('sizes', [{ name: 'sku', type: 'text' }, { name: 'priceInEUR', type: 'number' }]),
  named('payments', [{ name: 'billingAddress', type: 'json' }]),
  named('returns', [{ name: 'order', type: 'relationship', relationTo: 'purchases' }]),
  { ...named('accounts'), auth: true }]
const installDefaultAccess = invoicesPlugin({ ordersSlug: 'purchases' })
const install = invoicesPlugin({ ordersSlug: 'purchases', invoicesSlug: 'bills', countersSlug: 'serials',
  customersSlug: 'accounts', productsSlug: 'catalog', variantsSlug: 'sizes', transactionsSlug: 'payments',
  refundsSlug: 'returns', seller: { name: 'Kiln Works' }, taxRate: 20, footer: 'Made by hand',
  readAccess: ({ req }) => req.user ? { 'buyer.email': { equals: req.user.email } } : false })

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
      const access = 'access' in field ? field.access : undefined
      expect(access && 'update' in access && access.update?.(inputs)).toBe(false)
      if ('fields' in field) check(field.fields)
    }
  }
  check(invoice.fields)
  const createAccess = () => true
  expect(invoicesPlugin({ createAccess })(base).collections![1]!.access!.create).toBe(createAccess)
})

describe('issuing against a Mongo replica set', () => {
  let db: MongoMemoryReplSet
  let payload: Payload
  let account: { id: string | number; email: string }
  beforeAll(async () => {
    db = await MongoMemoryReplSet.create({ replSet: { count: 1 } })
    payload = await getPayload({ config: buildConfig({ secret: 'local-invoice-fixture-secret', admin: { user: 'accounts' },
      db: mongooseAdapter({ url: db.getUri('shop') }), collections,
      // The last installation supplies the runtime options for calls without overrides.
      plugins: [installDefaultAccess, install], typescript: { autoGenerate: false } }) })
    const models = (payload.db as unknown as {
      collections: Record<string, {
        createCollection: () => Promise<unknown>
        ensureIndexes: () => Promise<unknown>
      }>
    }).collections
    for (const m of Object.values(models)) await m.createCollection().catch(() => undefined)
    for (const m of Object.values(models)) await m.ensureIndexes()
    account = await payload.create({ collection: 'accounts', data: { email: 'potter@example.test', password: 'local-only-password' } }) as typeof account
  })
  afterAll(async () => { await payload?.destroy(); await db?.stop() })
  const purchase = (extra = {}) => payload.create({ collection: 'purchases', data: { amount: 120, currency: 'EUR', ...extra } })
  const invoice = async () => issueInvoice(payload, { order: (await purchase()).id })
  const missing = '000000000000000000000001'

  it('denies ordinary reads and creates by default and stores a text refund without a refunds collection', async () => {
    const config = { invoicesSlug: 'invoices', countersSlug: 'invoice-counters', refundsSlug: '', taxRate: 0 }
    const bill = await issueInvoice(payload, { order: (await purchase()).id, config })
    const req = await createLocalReq({}, payload)
    req.user = { ...account, collection: 'accounts' } as NonNullable<typeof req.user>
    await expect(payload.findByID({ collection: 'invoices', id: bill.id, req, user: req.user, overrideAccess: false })).rejects.toThrow()
    await expect(payload.create({ collection: 'invoices', req, user: req.user, overrideAccess: false,
      data: { ...bill, id: undefined, number: 'MANUAL' } })).rejects.toThrow()
    const cn = await issueCreditNote(payload, { invoice: bill.id, amount: 10, config, refund: 123 })
    expect(cn).toMatchObject({ refund: '123', net: 10, tax: 0 })
  })

  it('refuses an order object without creating an invoice or counter', async () => {
    const order = await purchase()
    const counts = () => Promise.all(['bills', 'serials'].map(collection => payload.count({ collection })))
    const before = await counts()
    // @ts-expect-error Exercise the runtime check for callers passing a document.
    await expect(issueInvoice(payload, { order })).rejects.toMatchObject({ code: 'OrderNotFound' })
    expect(await counts()).toEqual(before)
  })

  it('copies catalog, transaction and customer data and balances whole minor units', async () => {
    const product = await payload.create({ collection: 'catalog', data: { title: 'Cup', priceInEUR: 30 } })
    const variant = await payload.create({ collection: 'sizes', data: { sku: 'L', priceInEUR: 40 } })
    const tx = await payload.create({ collection: 'payments', data: { billingAddress: { firstName: 'Kim', lastName: 'Clay', city: 'Mesa' } } })
    const order = await purchase({ items: [{ product: product.id, quantity: 1 }, { product: product.id, variant: variant.id, quantity: 2 }],
      transactions: [tx.id], shippingAddress: { city: 'Tempe' }, customer: account.id, customerEmail: 'shop@example.test', orderNumber: 'SHOP-A' })
    const bill = await issueInvoice(payload, { order: order.id, dueAt: '2028-03-01T00:00:00.000Z', notes: 'Fragile' })
    expect(bill).toMatchObject({ orderReference: 'SHOP-A', kind: 'invoice', total: 120, net: 100, tax: 20, taxRate: 20,
      currency: 'EUR', decimals: 2, footer: 'Made by hand', notes: 'Fragile', seller: { name: 'Kiln Works' },
      buyer: { name: 'Kim Clay', city: 'Mesa', email: 'shop@example.test' }, dueAt: '2028-03-01T00:00:00.000Z' })
    expect(bill.lines).toMatchObject([{ description: 'Cup', lineTotal: 30, product: product.id },
      { sku: 'L', unitPrice: 40, quantity: 2, lineTotal: 80, variant: variant.id }, { description: 'Adjustment', lineTotal: 10 }])
    await payload.update({ collection: 'catalog', id: product.id, data: { title: 'Mug' } })
    expect((await payload.findByID({ collection: 'bills', id: bill.id })).lines[0].description).toBe('Cup')
    const ship = await issueInvoice(payload, { order: (await purchase({ shippingAddress: { city: 'Tempe' }, customer: account.id })).id })
    expect(ship.buyer).toMatchObject({ city: 'Tempe', email: account.email })
  })

  it.each(['USD','GBP','CAD'])('uses supplied snapshots, negative adjustments and configured decimals for %s', async currency => {
    const party = Object.fromEntries(addressKeys.map(k => [k, k]))
    const bill = await issueInvoice(payload, { order: (await purchase({ currency, amount: 101 })).id,
      seller: party, buyer: party, lines: [{ description: 'Bowl', quantity: 2, unitPrice: 51 }] })
    expect(bill).toMatchObject({ currency, decimals: 2, buyer: party, seller: party, net: 84, tax: 17 })
    expect(bill.lines[1]).toMatchObject({ description: 'Adjustment', lineTotal: -1 })
  })

  it.each([['jpy', 0], ['KWD', 3]] as const)('snapshots %s precision for credits', async (currency, decimals) => {
    const bill = await issueInvoice(payload, { order: (await purchase({ currency })).id })
    const credit = await issueCreditNote(payload, { invoice: bill.id, amount: 15, config: { currencies: [] } })
    for (const doc of [bill, credit]) expect(doc).toMatchObject({ currency: currency.toUpperCase(), decimals })
  })

  it('uses the supplied precision', async () => {
    const order = (await purchase()).id
    const config = { currencies: [{ code: 'eur', decimals: 4 }] }
    await expect(issueInvoice(payload, { order, config })).resolves.toMatchObject({ decimals: 4 })
  })

  it('refuses unknown currencies before writing', async () => {
    const refuse = async (order: string | number, currencies?: { code: string; decimals: number }[]) => {
      await expect(issueInvoice(payload, { order, config: { currencies } })).rejects.toMatchObject({ code: 'UnknownCurrency' })
      expect((await payload.count({ collection: 'bills', where: { order: { equals: order } } })).totalDocs).toBe(0)
    }
    for (const currency of ['XYZ', '']) await refuse((await purchase({ currency })).id)
    const order = (await purchase()).id
    await refuse(order, [])
    await refuse(order, [{ code: 'EUR', decimals: 9 }])
    const ordersConfig = payload.collections.purchases!.config
    const fields = ordersConfig.fields
    try {
      ordersConfig.fields = []
      await refuse(order)
    } finally {
      ordersConfig.fields = fields
    }
  })

  it('returns public, coded refusals for invalid input', async () => {
    const id = (await purchase()).id
    for (const [promise, code] of [
      [() => issueInvoice(payload, { order: missing }), 'OrderNotFound'],
      [() => issueInvoice(payload, { order: id, seller: {} }), 'NoSeller'],
      [async () => issueInvoice(payload, { order: (await purchase({ amount: 1.1 })).id }), 'InvalidAmount'],
      [() => issueInvoice(payload, { order: id, lines: [{ description: 'x', quantity: 1, unitPrice: 0.1 }] }), 'TotalMismatch'],
      [() => issueCreditNote(payload, { invoice: missing, amount: 1 }), 'InvoiceNotFound'],
      [() => issueInvoice(payload, { order: id, lines: [{ description: 'x', quantity: 2, unitPrice: 0.5 }] }), 'TotalMismatch'],
    ] as const) {
      await expect(promise()).rejects.toMatchObject({ code, status: 400, isPublic: true })
      expect(refusalCodes).toContain(code)
    }
    expect(new InvoiceError('NumberUnavailable')).toBeInstanceOf(Error)
  })

  it('allocates contiguous numbers under contention and rejects simultaneous duplicates', async () => {
    const docs = await Promise.all(Array.from({ length: 6 }, () => purchase()))
    const config = { series: 'RACE' }
    const bills = await Promise.all(docs.map(doc => issueInvoice(payload, { order: doc.id, config })))
    expect(bills.map(b => b.sequence).sort()).toEqual([1,2,3,4,5,6])
    for (const b of bills) expect(b.number).toBe('RACE-' + new Date(b.issuedAt).getUTCFullYear() + '-' + String(b.sequence).padStart(5,'0'))
    const order = (await purchase()).id
    const results = await Promise.allSettled(['A','B'].map(series => issueInvoice(payload, { order, config: { series } })))
    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1)
    expect(results.find(r => r.status === 'rejected')).toMatchObject({ reason: { code: 'AlreadyIssued' } })
    await expect(issueInvoice(payload, { order, allowDuplicate: true })).resolves.toMatchObject({ order })
  })

  it('rolls back the number if document validation fails', async () => {
    const order = (await purchase()).id
    const config = { series: 'ROLLBACK' }
    await expect(issueInvoice(payload, { order, config, lines: [{ description: '', quantity: 1, unitPrice: 120 }] })).rejects.toThrow()
    expect((await issueInvoice(payload, { order, config })).sequence).toBe(1)
  })

  it('starts a fresh UTC year and participates in an existing request transaction', async () => {
    const order = (await purchase()).id
    const config = { series: 'JAN', invoicesSlug: 'bills', countersSlug: 'serials' }
    const prior = new Date().getUTCFullYear() - 1
    await payload.create({ collection: 'serials', data: { key: 'JAN:' + prior, year: prior, series: 'JAN', next: 888 } })
    const req = await createLocalReq({}, payload)
    const transactionID = await payload.db.beginTransaction()
    if (transactionID == null) throw new Error('Expected a replica-set transaction')
    req.transactionID = transactionID
    try {
      expect((await issueInvoice(payload, { req, config, order })).sequence).toBe(1)
    } finally {
      await payload.db.rollbackTransaction(transactionID)
    }
    const bill = await issueInvoice(payload, { config, order })
    expect(bill).toMatchObject({ sequence: 1, series: 'JAN', buyer: { email: '', name: '' } })
    expect(bill.year).toBe(new Date(bill.issuedAt).getUTCFullYear())
  })

  it('refuses issuing when the adapter cannot start a transaction', async () => {
    const order = (await purchase()).id
    const begin = vi.spyOn(payload.db, 'beginTransaction').mockResolvedValueOnce(null)
    try {
      await expect(issueInvoice(payload, { order })).rejects.toMatchObject({ code: 'NumberUnavailable' })
    } finally {
      begin.mockRestore()
    }
  })

  it('bounds retries and leaves the next number available after persistent contention', async () => {
    const order = (await purchase()).id
    const config = { series: 'RETRY' }
    await issueInvoice(payload, { order, config })
    const update = vi.spyOn(payload.db, 'updateOne').mockRejectedValue(new Error('write conflict'))
    try {
      await expect(issueInvoice(payload, { order, config, allowDuplicate: true })).rejects.toMatchObject({ code: 'NumberUnavailable' })
      expect(update.mock.calls.length).toBeGreaterThan(1)
      expect(update.mock.calls.length).toBeLessThan(100)
      expect(update).toHaveBeenCalledWith(expect.objectContaining({
        id: expect.anything(), data: { next: { $inc: 1 } },
      }))
    } finally {
      update.mockRestore()
    }
    expect((await issueInvoice(payload, { order, config, allowDuplicate: true })).sequence).toBe(2)
  })

  it('enforces permanence and closes direct access', async () => {
    const bill = await invoice()
    for (const overrideAccess of [false,true]) {
      await expect(payload.update({ collection: 'bills', id: bill.id, data: { total: 999 }, overrideAccess })).rejects.toThrow()
      await expect(payload.delete({ collection: 'bills', id: bill.id, overrideAccess })).rejects.toThrow()
    }
    await expect(payload.create({ collection: 'bills', data: {}, overrideAccess: false })).rejects.toThrow()
    await expect(payload.findByID({ collection: 'bills', id: bill.id, overrideAccess: false })).rejects.toThrow()
  })

  it('refuses an invoice object without creating a credit note or counter', async () => {
    const bill = await invoice()
    const counts = () => Promise.all(['bills', 'serials'].map(collection => payload.count({ collection })))
    const before = await counts()
    // @ts-expect-error Exercise the runtime check for callers passing a document.
    await expect(issueCreditNote(payload, { invoice: bill, amount: 1 })).rejects.toMatchObject({ code: 'InvoiceNotFound' })
    expect(await counts()).toEqual(before)
  })

  it('refuses missing refunds, refunds from another order and refund objects', async () => {
    const bill = await invoice()
    const other = await purchase()
    const refund = await payload.create({ collection: 'returns', data: { order: other.id } })
    const args = { invoice: bill.id, amount: 1 }
    for (const id of [missing, refund.id])
      await expect(issueCreditNote(payload, { ...args, refund: id })).rejects.toMatchObject({ code: 'RefundNotFound' })
    const forged = { id: refund.id, order: bill.order }
    // @ts-expect-error Exercise the runtime check for refund documents.
    await expect(issueCreditNote(payload, { ...args, refund: forged })).rejects.toMatchObject({ code: 'RefundNotFound' })
  })

  it('credits snapshots, rejects invalid amounts and enforces one credit per refund', async () => {
    const bill = await invoice()
    const refund = (await payload.create({ collection: 'returns', data: { order: bill.order } })).id
    const args = { invoice: bill.id, amount: 30, refund, notes: 'Returned' }
    for (const amount of [0,-1,0.5]) await expect(issueCreditNote(payload, { ...args, amount })).rejects.toMatchObject({ code: 'InvalidAmount' })
    const cn = await issueCreditNote(payload, args)
    expect(cn).toMatchObject({ series: 'CN', kind: 'credit-note', creditedNumber: bill.number, creditedInvoice: bill.id,
      refund, notes: 'Returned', total: 30, net: 25, tax: 5, seller: bill.seller, buyer: bill.buyer, currency: bill.currency })
    await expect(issueCreditNote(payload, args)).rejects.toMatchObject({ code: 'AlreadyIssued' })
    await expect(issueCreditNote(payload, { ...args, allowDuplicate: true })).resolves.toMatchObject({ total: 30 })
    await expect(issueCreditNote(payload, { ...args, invoice: cn.id })).rejects.toMatchObject({ code: 'InvoiceNotFound' })
  })

  it('enforces the credit ceiling across concurrent series', async () => {
    const bill = await invoice()
    const results = await Promise.allSettled(['C1','C2'].map(creditNoteSeries => issueCreditNote(payload, {
      invoice: bill.id, amount: 70, config: { creditNoteSeries },
    })))
    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1)
    expect(results.find(r => r.status === 'rejected')).toMatchObject({ reason: { code: 'OverCredited' } })
    await expect(issueCreditNote(payload, { invoice: bill.id, amount: 50 })).resolves.toMatchObject({ total: 50 })
  })

  it('serializes a shared refund even when two different invoices are credited', async () => {
    const order = (await purchase()).id
    const first = await issueInvoice(payload, { order })
    const second = await issueInvoice(payload, { order, allowDuplicate: true })
    const refund = (await payload.create({ collection: 'returns', data: { order } })).id
    const results = await Promise.allSettled([first, second].map(bill =>
      issueCreditNote(payload, { invoice: bill.id, refund, amount: 5 })))
    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1)
    expect(results.find(r => r.status === 'rejected')).toMatchObject({ reason: { code: 'AlreadyIssued' } })
  })

  it('serves paginated stored PDFs through request-user query access and uniform 404s', async () => {
    const bill = await issueInvoice(payload, { order: (await purchase()).id, buyer: { email: account.email },
      config: { series: 'SHOP/BLUE' }, notes: '🏺'.repeat(8000),
      lines: Array.from({ length: 120 }, () => ({ description: '陶器', quantity: 1, unitPrice: 1 })) })
    const get = async (id: string | number, email?: string) => {
      const req = await createLocalReq({}, payload)
      if (email) req.user = { ...account, email, collection: 'accounts' } as NonNullable<typeof req.user>
      req.routeParams = { id: String(id) }
      const endpoints = payload.collections.bills!.config.endpoints
      const endpoint = endpoints && endpoints.find(e => e.method === 'get' && e.path === '/:id/pdf')
      if (!endpoint) throw new Error('PDF endpoint missing')
      return endpoint.handler(req)
    }
    const ok = await get(bill.id, account.email)
    expect(ok.status).toBe(200)
    expect(ok.headers.get('content-type')).toBe('application/pdf')
    expect(ok.headers.get('content-disposition')).toBe('inline; filename="' + bill.number.replace('/','_') + '.pdf"')
    expect(ok.headers.get('cache-control')).toBe('private, no-store')
    expect((await PDFDocument.load(await ok.arrayBuffer())).getPageCount()).toBeGreaterThan(1)
    for (const denied of [await get(bill.id, 'other@example.test'), await get(bill.id), await get(missing, account.email), await get('bad!', account.email)]) {
      expect(denied.status).toBe(404)
      expect(await denied.text()).toBe('')
    }
  })
})
