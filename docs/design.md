# Plan: invoices plugin

Status: proposed, 2027-01-01.

## What it does

Issues numbered invoices and credit notes for orders in a Payload ecommerce site, keeps them unchanged once issued, and serves each one as a PDF. It does not take payments, send email or issue anything on its own: the site calls it.

Payload 3.94 or newer, ESM, TypeScript.

## Exports

- `invoicesPlugin(options)`
- `issueInvoice(payload, { order, req?, config?, seller?, buyer?, lines?, dueAt?, notes?, allowDuplicate? })`
- `issueCreditNote(payload, { invoice, amount, req?, config?, refund?, notes?, allowDuplicate? })`
- `InvoiceError`, `refusalCodes` and the option and argument types

Both issue functions are server code and write with access checks overridden. A site that exposes them through its own route or action must check who is asking.

## Options

All optional.

| Option | Default | |
| --- | --- | --- |
| `createAccess`, `readAccess` | refuse everyone | Payload `Access` functions |
| `currencies` | the store's ecommerce currencies | `{ code, decimals }[]`. When set, it is the only source. |
| `ordersSlug`, `invoicesSlug`, `countersSlug` | `orders`, `invoices`, `invoice-counters` | |
| `customersSlug`, `productsSlug`, `variantsSlug`, `transactionsSlug` | `users`, `products`, `variants`, `transactions` | |
| `refundsSlug` | empty | When set and installed, `refund` is a relationship. Otherwise it is text. |
| `seller` | empty | A seller name is required before anything can be issued |
| `series`, `creditNoteSeries` | `INV`, `CN` | |
| `taxRate` | 0 | Percent, already included in the order total |
| `footer` | empty | |

The plugin runs after the orders collection exists. Without it, the config is returned unchanged.

## Collections

### invoices

`number` (unique), `kind` (`invoice` or `credit-note`), `series`, `year`, `sequence`, `issuedAt`, `dueAt`, `order`, `orderReference`, `creditedInvoice`, `creditedNumber`, `refund`, `seller` and `buyer` (name, email, phone, address, registration and tax numbers), `lines` (description, sku, quantity, unitPrice, lineTotal, product, variant), `currency`, `decimals`, `net`, `taxRate`, `tax`, `total`, `notes`, `footer`, `voidedAt`, `voidReason`.

Everything is copied into the document when it is issued, so later changes to an order or product do not change it.

### invoice-counters

`key`, `series`, `year`, `next`. Hidden in the admin panel. The same collection holds the rows used to make concurrent issuing wait its turn.

## Who can read or change what

| | Create | Read | Update | Delete |
| --- | --- | --- | --- | --- |
| invoices | `createAccess`, else no one | `readAccess`, else no one | no one | no one |
| counters | no one | no one | no one | no one |

Update and delete are also refused by hooks, so code that overrides access is refused too.

`GET /api/invoices/:id/pdf` needs a signed-in user and loads the invoice with that user's own read access, including any `Where` rule. Signed out, not allowed, missing and malformed ids all get the same empty 404. Responses are `private, no-store`.

## Rules

- Numbers look like `INV-2027-00001`: one sequence per series and UTC year, claimed in the same transaction as the document.
- One invoice per order and one credit note per refund, unless the caller asks for a duplicate.
- Credit notes for an invoice never add up to more than its total, including when issued at the same moment.
- Each currency's number of decimals comes from the store's ecommerce currency configuration, or from `currencies`. An order in a currency with no known decimals is refused before a number is claimed. A credit note keeps the original invoice's decimals.
- Amounts are whole minor units. `net` is the total divided by (1 + rate / 100), rounded to the nearest unit, and `tax` is the rest, so the two always add up to the total.
- If the lines do not add up to the order total, one `Adjustment` line covers the difference.
- Refusals throw `InvoiceError` with one of `refusalCodes`.
- A database with transactions is required. MongoDB needs a replica set.

## Limits of the first version

The PDF uses a standard font, and characters it cannot draw print as `?`. No custom templates, emailing or automatic issuing.

## Pull requests to follow

1. The collections, options and access rules.
2. Issuing invoices and numbering.
3. Credit notes.
4. The PDF endpoint.

Each comes with tests. Tests use a real MongoDB replica set and made-up data, and cover refused access, concurrent issuing, amounts and rounding, and crediting more than the invoice total.
