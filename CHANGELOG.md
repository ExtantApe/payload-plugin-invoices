# Changelog

## Unreleased

- Repo set up.
- Proposed a plan for the first version in `docs/design.md`.
- The invoice and counter collections, their options and access rules. Both refuse everyone unless the site says otherwise.
- The README example now requires a verified customer account with a non-empty email to read invoices.
- `issueInvoice`: numbered invoices copied from an order, with currency decimals taken from the store configuration.
- Fixed a TypeScript error when reading the updated invoice counter.
- Invoice issuance now rejects order objects and loads orders and related records by ID.
- Documented how current variant and product prices affect the Adjustment line.
- `issueCreditNote`: partial credit notes that never add up to more than their invoice.
- Credit notes reject invoice objects and load invoices by ID.
- Credit notes now verify that a linked refund belongs to the invoice’s order.
- PDF download at `GET /api/invoices/:id/pdf`, limited to what the signed-in user can read.

**Tested:** GitHub CI runs the typecheck, tests and build.

**Not tested:** nothing was run locally. Postgres and SQLite are untried.
