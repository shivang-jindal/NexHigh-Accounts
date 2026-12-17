# Wholesale orders: implementation and verification

## Workflow

The order workflow is an operational layer over the existing accounting and
inventory records. It keeps the accounting source of truth in `vouchers` and
the stock source of truth in `stock_journal` / `stock_movements`.

An order moves through:

`draft → quoted → confirmed → reserved → picked → packed → dispatched → invoiced → partially_paid / paid`

Orders can be partially dispatched and returned. A cancellation is allowed
before dispatch and releases active reservations. Dispatches create outward
stock movements; invoices create balanced Sales vouchers; payments create
Receipt vouchers; returns create Credit Note vouchers and inward stock
movements. Order events retain the actor, action, status change, and linked
voucher or journal reference.

## API

All endpoints use the current authenticated company session and are subject to
the existing voucher-module access restriction.

| Method | Route | Purpose |
|---|---|---|
| `GET` | `/api/orders` | List orders; optional `status` and `q` filters |
| `GET` | `/api/orders/:id` | Read an order, lines, activity, payments and returns |
| `POST` | `/api/orders` | Create a draft with customer ledger and item lines |
| `PUT` | `/api/orders/:id` | Replace a draft's customer, dates, notes and lines |
| `POST` | `/api/orders/:id/quote` | Issue a quotation |
| `POST` | `/api/orders/:id/confirm` | Confirm a quotation |
| `POST` | `/api/orders/:id/reserve` | Reserve available stock; rejects overselling |
| `POST` | `/api/orders/:id/pick` | Mark reserved stock picked |
| `POST` | `/api/orders/:id/pack` | Mark picked stock packed |
| `POST` | `/api/orders/:id/dispatch` | Dispatch reserved quantities; supports partial quantities |
| `POST` | `/api/orders/:id/invoice` | Post a Sales voucher after full dispatch |
| `POST` | `/api/orders/:id/payments` | Post a Receipt voucher; requires an idempotency key |
| `POST` | `/api/orders/:id/returns` | Post a Credit Note and returned stock; requires an idempotency key |
| `POST` | `/api/orders/:id/cancel` | Cancel a pre-dispatch order and release reservations |

## Data and accounting controls

- Database changes use additive `CREATE TABLE IF NOT EXISTS` statements during
  the existing unlock migration. Existing voucher and stock tables are not
  rewritten.
- Customer ledgers must belong to the active company and be under Sundry
  Debtors. Payment ledgers must be company-local Cash or Bank accounts.
- Customer and supplier ledgers expose a profile code, contact/tax fields,
  credit limit, and credit period. Codes are unique per company and party type.
  Customer order confirmation checks posted receivables plus other confirmed,
  uninvoiced orders. An administrator can approve an over-limit exception; the
  event is retained in the order history. Supplier profiles are ledger-backed;
  supplier payments and purchase history continue to use existing vouchers.
- Invoice due dates are calculated from the invoice date and the customer's
  configured credit period. Party summaries include voucher-derived balance,
  available credit, and overdue order totals.
- Reservation availability is calculated from opening stock and non-cancelled
  stock movements less all other active reservations for that company and
  stock item. Reservation and dispatch updates run inside database transactions.
- Invoices require the active Sales voucher type and Sales ledger. Taxable lines
  also require the company's tax output ledger. Credit notes reverse the same
  sales and tax totals and add returned stock to inventory.
- Payment and return requests require caller-provided idempotency keys; retries
  with a previously completed key return the existing record.

## Verification

- `node --check` passed for the changed server and browser JavaScript files.
- `npm test` passed: 1 isolated API workflow test, covering reservation-based
  oversell rejection, partial dispatch, invoice balance, idempotent payment and
  return retries, credit-limit enforcement and administrator exception logging,
  credit-period due date, credit note balance, and stock quantity reconciliation.
- The test uses a temporary in-memory SQLite database and synthetic ledgers and
  stock. It does not unlock, migrate, or modify the encrypted user database.
- The added wholesale-intelligence report received a syntax check, but its SQL
  queries were not executed in the last test run. The encrypted-database
  migration and external cloud sync also remain untested here.

## Current limits

- Stock reservations are company-wide per item; they do not allocate a specific
  warehouse, rack, or textile batch. A godown chosen at dispatch is recorded on
  the dispatch stock movement (warehouse attribution), but the reservation
  itself does not prove warehouse-level picking accuracy. Batch selection in
  the order flow is still not implemented; batches are maintained in the
  inventory master.
- The tax posting is a single configured tax output ledger. It does not split
  local and interstate GST or calculate statutory invoice fields. Accountant
  review and jurisdiction-specific tax validation are required before use for
  statutory invoices.
- Returns post a Credit Note and stock receipt; there is no separate RMA,
  inspection, refund, or exchange workflow yet.
- The current UI offers the main order actions. Editing existing drafts, batch
  selection, pick lists, packing documents, printable quotations, and dispatch
  documents remain to be added.
- This isolated workflow test does not replace a migration/restore rehearsal on
  a copy of the encrypted production database or the existing accountant review
  checklist. No third-party integration is included in this phase.
