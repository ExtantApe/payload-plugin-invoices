import { APIError, type Access, type PayloadRequest } from 'payload'

export const refusalCodes = ['AlreadyIssued', 'InvalidAmount', 'InvoiceImmutable', 'InvoiceNotFound',
  'NoSeller', 'NumberUnavailable', 'OrderNotFound', 'OverCredited', 'RefundNotFound', 'TotalMismatch', 'UnknownCurrency'] as const
export type RefusalCode = typeof refusalCodes[number]
export class InvoiceError extends APIError {
  readonly code: RefusalCode
  constructor(code: RefusalCode) {
    super(code, 400, { code }, true)
    this.code = code
  }
}
export const addressKeys = ['addressLine1','addressLine2','city','country','email','name','phone',
  'postalCode','registration','state','taxNumber','vatNumber'] as const
export type Address = Partial<Record<typeof addressKeys[number], string>>
export type ID = string | number
export interface InvoiceLine {
  description: string
  sku?: string
  quantity: number
  unitPrice: number
  lineTotal?: number
  product?: string
  variant?: string
}
export interface InvoicesPluginOptions {
  currencies?: { code: string; decimals: number }[]
  ordersSlug?: string
  invoicesSlug?: string
  countersSlug?: string
  refundsSlug?: string
  customersSlug?: string
  productsSlug?: string
  variantsSlug?: string
  transactionsSlug?: string
  createAccess?: Access
  readAccess?: Access
  seller?: Address
  series?: string
  creditNoteSeries?: string
  taxRate?: number
  footer?: string
}
export const defaults = {
  ordersSlug: 'orders', invoicesSlug: 'invoices', countersSlug: 'invoice-counters', refundsSlug: '',
  customersSlug: 'users', productsSlug: 'products', variantsSlug: 'variants', transactionsSlug: 'transactions',
  series: 'INV', creditNoteSeries: 'CN', seller: {} as Address, taxRate: 0, footer: '',
}
interface IssueArgs {
  req?: PayloadRequest
  config?: InvoicesPluginOptions
  notes?: string
  allowDuplicate?: boolean
}
export interface IssueInvoiceArgs extends IssueArgs {
  order: ID
  seller?: Address
  buyer?: Address
  lines?: InvoiceLine[]
  dueAt?: string
}
export interface IssueCreditNoteArgs extends IssueArgs {
  invoice: ID
  amount: number
  refund?: ID
}
