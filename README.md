# @extantape/payload-plugin-invoices

Issue numbered invoices and partial credit notes from a Payload ecommerce store. Each document stores the amounts, addresses and descriptions it was issued with. Each can be downloaded as a PDF.

**Status:** early. Nothing is published to npm yet.

## Installation

Install `@extantape/payload-plugin-invoices` in a Payload 3.94.2+ project. Register the plugin after the ecommerce plugin or collection that provides orders. The database must support transactions. With MongoDB, use a replica set.

```ts
import { invoicesPlugin } from '@extantape/payload-plugin-invoices'

const plugin = invoicesPlugin({
  seller: { name: 'Kiln Works', country: 'US' },
  taxRate: 20,
  footer: 'Thank you for your order.',
  readAccess: ({ req }) => {
    const { user } = req
    if (
      user?.collection !== 'customers' ||
      !('_verified' in user) ||
      user._verified !== true ||
      typeof user.email !== 'string' ||
      !user.email.trim()
    ) {
      return false
    }
    return { 'buyer.email': { equals: user.email } }
  },
})
// Add plugin to the Payload config's plugins array.
```

Enable `auth.verify` on the `customers` auth collection for this example. Without verification, someone could sign up with a guest's checkout email and read that guest's invoices.

Both `createAccess` and `readAccess` default to denying everyone. Grant direct create access only to callers trusted to supply a complete financial document. For customer downloads, choose a read rule appropriate to your store's identity model.

## Issue documents on the server

```ts
import { issueInvoice, issueCreditNote } from '@extantape/payload-plugin-invoices'

const invoice = await issueInvoice(payload, { order: order.id, req })
const credit = await issueCreditNote(payload, {
  invoice: invoice.id,
  amount: 250,
  refund: refund.id,
  notes: 'One item returned',
  req,
})
```

Authorize the caller before invoking either helper. Both use Payload's Local API with access override. An existing request transaction owns the commit and any retry. Otherwise the helper starts a transaction and retries conflicting counter writes. Numbering starts at one per series and UTC year. Additional internal rows in the hidden counter collection serialize checks on each order, credited invoice and refund across series and years.

Supply amounts in integer minor units. For example, `250` represents EUR 2.50. The order amount includes tax. For each order item, the invoice uses the current variant price if available, otherwise the current product price. Any difference between the line sum and the order amount appears as an Adjustment line. Supply `lines`, `seller`, `buyer`, `dueAt` or `notes` to customize a snapshot. Without an explicit buyer, billing details take precedence over shipping details. A credit note takes a positive integer amount and copies its parties and currency from the original invoice. Pass the invoice ID and, if you use a refunds collection, the ID of a refund from the same order.

Use `allowDuplicate: true` to issue another invoice for an order or another credit for a refund. The combined credits must still fit within the original total. Business refusals throw a public HTTP 400 `InvoiceError` with a `code` listed in `refusalCodes`.

## Configuration

| Option | Default |
| --- | --- |
| ordersSlug, invoicesSlug, countersSlug | orders, invoices, invoice-counters |
| customersSlug, productsSlug, variantsSlug, transactionsSlug | users, products, variants, transactions |
| refundsSlug | Empty string. A configured and installed refunds collection enables a relationship. Otherwise the refund identifier is text. |
| currencies | Read from the orders amount field at issue time. |
| series, creditNoteSeries | INV, CN |
| seller | Empty object. Supply a name at configuration or issue time. |
| taxRate, footer | 0 percent, empty string |
| createAccess, readAccess | Deny |

At issue time the plugin reads `admin.components.Field.clientProps.currenciesConfig.supportedCurrencies` from the orders collection's numeric `amount` field. Set `currencies?: { code: string; decimals: number }[]` to replace that list entirely, for example `currencies: [{ code: 'JPY', decimals: 0 }, { code: 'KWD', decimals: 3 }]`. Codes match case-insensitively. Missing configuration, an empty or unlisted order currency, or a decimal count outside the integers 0 through 8 raises `UnknownCurrency` before any write or number allocation. Credit notes copy the original invoice's decimal count.

Issuing helpers use the installed settings. Pass a partial `config` in the arguments to override settings for a call. Published types include `InvoicesPluginOptions`, `IssueInvoiceArgs`, `IssueCreditNoteArgs`, `Address`, `InvoiceLine` and `RefusalCode`.

## Download a PDF

An authenticated client can request `GET /api/invoices/:id/pdf` with its normal Payload credentials. Substitute the configured collection slug if needed. Downloads use the collection's read policy, including query constraints, and are served inline with private, no-store caching. Missing documents, invalid IDs and denied requests return HTTP 404. Issued documents are permanent, including when writes use access override.

## Development

Run `npm run typecheck`, `npm test` and `npm run build` with the Node version specified in package.json. Integration tests use a temporary MongoDB replica set and require an available MongoDB binary. MIT © EXTANT APE.
