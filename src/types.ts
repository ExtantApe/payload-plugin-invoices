import { APIError, type Access } from 'payload'

export const refusalCodes = ['InvoiceImmutable'] as const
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
export interface InvoicesPluginOptions {
  ordersSlug?: string
  invoicesSlug?: string
  countersSlug?: string
  refundsSlug?: string
  createAccess?: Access
  readAccess?: Access
}
export const defaults = {
  ordersSlug: 'orders', invoicesSlug: 'invoices', countersSlug: 'invoice-counters', refundsSlug: '',
}
