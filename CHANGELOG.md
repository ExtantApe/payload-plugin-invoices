# Changelog

## Unreleased

- Repo set up.
- Proposed a plan for the first version in `docs/design.md`.
- The invoice and counter collections, their options and access rules. Both refuse everyone unless the site says otherwise.
- `issueInvoice`: numbered invoices copied from an order, with currency decimals taken from the store configuration.
- `issueCreditNote`: partial credit notes that never add up to more than their invoice.
- PDF download at `GET /api/invoices/:id/pdf`, limited to what the signed-in user can read.

**Tested:** GitHub CI runs the typecheck, tests and build.

**Not tested:** nothing was run locally. Postgres and SQLite are untried.
