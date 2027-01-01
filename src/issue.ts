import { createLocalReq, type Field, type Payload, type PayloadRequest, type Where } from 'payload'
import { addressKeys, defaults, InvoiceError, type Address, type ID, type InvoiceLine,
  type InvoicesPluginOptions, type IssueInvoiceArgs, type IssueCreditNoteArgs } from './types.js'

// Source collections are host-defined. Resolve their selected fields at the Local API boundary.
type Row = Record<string, any>
function options(payload: Payload, overrides?: InvoicesPluginOptions) {
  const installed: InvoicesPluginOptions = payload.config.custom?.extantapeInvoices ?? {}
  return { ...defaults, ...installed, ...overrides }
}
function orderCurrencies(fields: Field[]): InvoicesPluginOptions['currencies'] {
  for (const field of fields) {
    if (field.type === 'number' && field.name === 'amount') {
      const component = field.admin?.components?.Field
      if (component && typeof component === 'object')
        return (component.clientProps as Row | undefined)?.currenciesConfig?.supportedCurrencies
    }
    if (field.type === 'tabs') {
      for (const tab of field.tabs) {
        if ('name' in tab && tab.name) continue
        const currencies = orderCurrencies(tab.fields)
        if (currencies) return currencies
      }
    } else if ('fields' in field && !('name' in field && field.name)) {
      const currencies = orderCurrencies(field.fields)
      if (currencies) return currencies
    }
  }
}

function retryable(error: unknown): boolean {
  if (!(error instanceof Error)) return false
  const e = error as Error & { code?: number | string; hasErrorLabel?: (s: string) => boolean }
  return e.hasErrorLabel?.('TransientTransactionError') === true || [112,11000,251,'40001','40P01'].includes(e.code ?? 0)
    || /write conflict|duplicate key|must be unique|transienttransactionerror/i.test(e.message)
    || retryable(e.cause)
}

async function atomic<T>(payload: Payload, source: PayloadRequest | undefined, work: (req: PayloadRequest) => Promise<T>) {
  if (source?.transactionID) return work(source)
  for (let attempt = 0; attempt < 16; attempt++) {
    const req = source ? Object.create(source) as PayloadRequest : await createLocalReq({}, payload)
    const id = await payload.db.beginTransaction()
    if (id == null) throw new InvoiceError('NumberUnavailable')
    req.transactionID = id
    try {
      const result = await work(req)
      await payload.db.commitTransaction(id)
      return result
    } catch (error) {
      await payload.db.rollbackTransaction(id)
      if (!retryable(error)) throw error
      await new Promise(resolve => setTimeout(resolve, (attempt + 1) * (2 + Math.random() * 8)))
    }
  }
  throw new InvoiceError('NumberUnavailable')
}

async function read(req: PayloadRequest, collection: string, value: unknown): Promise<Row | undefined> {
  if ((typeof value !== 'string' && typeof value !== 'number') || !req.payload.collections[collection]) return
  return await req.payload.findByID({ collection, id: value, req, depth: 0, overrideAccess: true, disableErrors: true }) ?? undefined
}
async function claim(req: PayloadRequest, collection: string, series: string, year: number) {
  const key = series + ':' + year
  const common = { collection, req, depth: 0, overrideAccess: true } as const
  const current = (await req.payload.find({ ...common, where: { key: { equals: key } }, limit: 1 })).docs[0]
  if (!current) {
    try {
      await req.payload.create({ ...common, data: { key, series, year, next: 2 } })
    } catch (error) {
      // Payload can translate an adapter's unique-index collision into field validation.
      const failure = error as { code?: string; data?: { errors?: { path?: string }[] } }
      if (failure?.code === '23505' || failure?.data?.errors?.some(e => e.path === 'key'))
        throw new Error('duplicate key', { cause: error })
      throw error
    }
    return 1
  }
  // Increment by id so SQL holds the row lock through commit, serializing checks after guard().
  // Use the post-increment value because another transaction may have claimed first.
  const updated = await req.payload.db.updateOne({
    collection, req, id: current.id,
    data: { next: { $inc: 1 } },
  }) as unknown as { next: number } | null | undefined
  if (!updated) throw new Error('write conflict claiming ' + key)
  return Number(updated.next) - 1
}
function party(source: Row = {}): Address {
  return Object.fromEntries(addressKeys.map(key => [key, String(source[key] ??
    (key === 'name' ? [source.firstName, source.lastName].filter(Boolean).join(' ') : ''))]))
}
function split(total: number, taxRate: number) {
  if (!Number.isFinite(taxRate) || taxRate < 0) throw new InvoiceError('InvalidAmount')
  const net = Math.round(total / (1 + taxRate / 100))
  return { net, tax: total - net, taxRate, total }
}
async function itemLine(req: PayloadRequest, o: typeof defaults, currency: string, item: Row): Promise<InvoiceLine> {
  const product = await read(req, o.productsSlug, item.product)
  const variant = await read(req, o.variantsSlug, item.variant)
  const price = 'priceIn' + currency.toUpperCase()
  return { description: String(variant?.title ?? product?.title ?? item.description ?? 'Item'),
    sku: variant?.sku ?? product?.sku, quantity: item.quantity ?? 1, unitPrice: variant?.[price] ?? product?.[price] ?? 0,
    product: product && String(product.id), variant: variant && String(variant.id) }
}
function balance(lines: InvoiceLine[], total: number) {
  const result = lines.map(line => {
    const lineTotal = line.lineTotal ?? line.quantity * line.unitPrice
    if (!Number.isSafeInteger(line.unitPrice) || !Number.isSafeInteger(lineTotal)) throw new InvoiceError('TotalMismatch')
    return { ...line, lineTotal }
  })
  const difference = total - result.reduce((sum, line) => sum + line.lineTotal, 0)
  if (!Number.isSafeInteger(difference)) throw new InvoiceError('TotalMismatch')
  if (difference) result.push({ description: 'Adjustment', quantity: 1, unitPrice: difference, lineTotal: difference })
  return result
}
async function persist(req: PayloadRequest, o: typeof defaults, series: string, data: Row) {
  const issuedAt = new Date()
  const year = issuedAt.getUTCFullYear()
  const sequence = await claim(req, o.countersSlug, series, year)
  const number = [series, year, String(sequence).padStart(5, '0')].join('-')
  return req.payload.create({ collection: o.invoicesSlug, req, overrideAccess: true, depth: 0,
    data: { ...data, number, series, year, sequence, issuedAt: issuedAt.toISOString() } })
}
// Separate guard rows in year zero serialize business checks across series and calendar rollovers.
async function guard(req: PayloadRequest, o: typeof defaults, subject: string, id: ID) {
  await claim(req, o.countersSlug, JSON.stringify([o.invoicesSlug, subject, String(id)]), 0)
}
async function matching(req: PayloadRequest, collection: string, where: Where, all = false) {
  return (await req.payload.find({ collection, where, req, depth: 0, overrideAccess: true,
    limit: all ? 0 : 1, pagination: !all })).docs
}
export async function issueInvoice(payload: Payload, args: IssueInvoiceArgs) {
  const o = options(payload, args.config)
  return atomic(payload, args.req, async req => {
    const order = await read(req, o.ordersSlug, args.order)
    if (!order) throw new InvoiceError('OrderNotFound')
    const currency = typeof order.currency === 'string' ? order.currency.trim().toUpperCase() : ''
    const currencies = o.currencies ?? orderCurrencies(payload.collections[o.ordersSlug]?.config.fields ?? [])
    const decimals = Array.isArray(currencies)
      ? currencies.find(entry => entry?.code?.toUpperCase() === currency)?.decimals : undefined
    if (!currency || decimals == null || !Number.isInteger(decimals) || decimals < 0 || decimals > 8)
      throw new InvoiceError('UnknownCurrency')
    await guard(req, o, 'order', order.id)
    if (!args.allowDuplicate && (await matching(req, o.invoicesSlug, { and: [
      { kind: { equals: 'invoice' } }, { order: { equals: order.id } },
    ] })).length) throw new InvoiceError('AlreadyIssued')
    const seller = party(args.seller ?? o.seller)
    if (!seller.name?.trim()) throw new InvoiceError('NoSeller')
    if (!Number.isSafeInteger(order.amount)) throw new InvoiceError('InvalidAmount')
    let lines = args.lines
    if (!lines) {
      lines = []
      for (const item of order.items ?? []) lines.push(await itemLine(req, o, currency, item))
    }
    let buyer = party(args.buyer)
    if (!args.buyer) {
      const tx = await read(req, o.transactionsSlug, order.transactions?.[0] ?? order.transaction)
      buyer = party(tx?.billingAddress ?? order.shippingAddress ?? {})
      buyer.email = order.customerEmail || (await read(req, o.customersSlug, order.customer))?.email || ''
    }
    return persist(req, o, o.series, { kind: 'invoice', order: order.id,
      orderReference: String(order.orderReference ?? order.orderNumber ?? order.reference ?? order.id), seller, buyer, currency, decimals,
      lines: balance(lines, order.amount), ...split(order.amount, o.taxRate), dueAt: args.dueAt, notes: args.notes, footer: o.footer })
  })
}
export async function issueCreditNote(payload: Payload, args: IssueCreditNoteArgs) {
  const o = options(payload, args.config)
  return atomic(payload, args.req, async req => {
    const invoice = await read(req, o.invoicesSlug, args.invoice)
    if (invoice?.kind !== 'invoice') throw new InvoiceError('InvoiceNotFound')
    if (!Number.isSafeInteger(args.amount) || args.amount <= 0) throw new InvoiceError('InvalidAmount')
    await guard(req, o, 'credit', invoice.id)
    const refundField = payload.collections[o.invoicesSlug]?.config.fields.find(field => 'name' in field && field.name === 'refund')
    const refund = args.refund == null || refundField?.type === 'relationship' ? args.refund : String(args.refund)
    if (refund != null) {
      if (refundField?.type === 'relationship') {
        const record = await read(req, o.refundsSlug, refund)
        if (record?.order == null || invoice.order == null || String(record.order) !== String(invoice.order))
          throw new InvoiceError('RefundNotFound')
      }
      await guard(req, o, 'refund', refund)
      if (!args.allowDuplicate && (await matching(req, o.invoicesSlug, { refund: { equals: refund } })).length)
        throw new InvoiceError('AlreadyIssued')
    }
    const previous = await matching(req, o.invoicesSlug, { creditedInvoice: { equals: invoice.id } }, true)
    if (previous.reduce((sum, row) => sum + Number(row.total), 0) + args.amount > invoice.total)
      throw new InvoiceError('OverCredited')
    const line = { description: 'Credit for ' + invoice.number, quantity: 1, unitPrice: args.amount, lineTotal: args.amount }
    return persist(req, o, o.creditNoteSeries, { kind: 'credit-note', order: invoice.order, orderReference: invoice.orderReference,
      creditedInvoice: invoice.id, creditedNumber: invoice.number, refund, seller: party(invoice.seller), buyer: party(invoice.buyer),
      currency: invoice.currency, decimals: invoice.decimals, ...split(args.amount, invoice.taxRate ?? 0),
      lines: [line], notes: args.notes, footer: o.footer })
  })
}
