# @extantape/payload-plugin-invoices

Invoices for Payload ecommerce stores. This version adds the invoice and counter collections, their options and their access rules. Issuing invoices, credit notes and PDF downloads are not built yet.

**Status:** early. Nothing is published to npm yet.

## Installation

Install `@extantape/payload-plugin-invoices` in a Payload 3.94.2+ project. Register the plugin after the ecommerce plugin or collection that provides orders.

```ts
import { invoicesPlugin } from '@extantape/payload-plugin-invoices'

const plugin = invoicesPlugin({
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

## Configuration

| Option | Default |
| --- | --- |
| ordersSlug, invoicesSlug, countersSlug | orders, invoices, invoice-counters |
| refundsSlug | Empty string. A configured and installed refunds collection enables a relationship. Otherwise the refund identifier is text. |
| createAccess, readAccess | Deny |

## Development

Run `npm run typecheck`, `npm test` and `npm run build` with the Node version specified in package.json. MIT © EXTANT APE.
