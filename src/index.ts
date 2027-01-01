import type { CollectionConfig, Config, Field } from 'payload'
import { addressKeys, defaults, InvoiceError, type InvoicesPluginOptions } from './types.js'
import { pdfEndpoint } from './pdf.js'
export * from './types.js'
export { issueInvoice, issueCreditNote } from './issue.js'

const deny = () => false
const immutable = (): never => { throw new InvoiceError('InvoiceImmutable') }
const text = (name: string, required = false): Field => ({ name, type: 'text', required })
const number = (name: string, required = false): Field => ({ name, type: 'number', required })
const party = (name: string): Field => ({ name, type: 'group', fields: addressKeys.map(key => text(key)) })
function permanent(field: Field): Field {
  if ('fields' in field) field = { ...field, fields: field.fields.map(permanent) }
  return { ...field, access: { update: deny } } as Field
}
export function invoicesPlugin(options: InvoicesPluginOptions = {}) {
  return (config: Config): Config => {
    const o = { ...defaults, ...options }
    const collections = config.collections ?? []
    if (!collections.some(c => c.slug === o.ordersSlug)) return config
    const invoices: CollectionConfig = {
      slug: o.invoicesSlug, admin: { useAsTitle: 'number' },
      access: { create: o.createAccess ?? deny, read: o.readAccess ?? deny, update: deny, delete: deny },
      hooks: { beforeChange: [({ operation }) => { if (operation === 'update') immutable() }], beforeDelete: [immutable] },
      endpoints: [pdfEndpoint(o.invoicesSlug)],
      fields: ([
        { name: 'number', type: 'text', required: true, unique: true, index: true },
        { name: 'kind', type: 'select', required: true, options: ['invoice','credit-note'] },
        text('series', true), number('year', true), number('sequence', true),
        { name: 'issuedAt', type: 'date', required: true, index: true }, { name: 'dueAt', type: 'date' },
        { name: 'order', type: 'relationship', relationTo: o.ordersSlug }, text('orderReference'),
        { name: 'creditedInvoice', type: 'relationship', relationTo: o.invoicesSlug }, text('creditedNumber'),
        o.refundsSlug && collections.some(c => c.slug === o.refundsSlug)
          ? { name: 'refund', type: 'relationship', relationTo: o.refundsSlug } : text('refund'),
        party('seller'), party('buyer'),
        { name: 'lines', type: 'array', fields: [text('description', true), text('sku'), number('quantity'),
          number('unitPrice'), number('lineTotal'), text('product'), text('variant')] },
        text('currency'), number('decimals'), number('net'), number('taxRate'), number('tax'), number('total',true),
        { name: 'notes', type: 'textarea' }, { name: 'footer', type: 'textarea' },
        { name: 'voidedAt', type: 'date' }, text('voidReason'),
      ] satisfies Field[]).map(permanent),
    }
    const counters: CollectionConfig = {
      slug: o.countersSlug, admin: { hidden: true },
      access: { admin: deny, create: deny, read: deny, readVersions: deny, update: deny, delete: deny, unlock: deny },
      fields: [{ name: 'key', type: 'text', required: true, unique: true, index: true },
        text('series',true), number('year',true), number('next',true)],
    }
    return { ...config, collections: [...collections, invoices, counters],
      custom: { ...config.custom, extantapeInvoices: options } }
  }
}
