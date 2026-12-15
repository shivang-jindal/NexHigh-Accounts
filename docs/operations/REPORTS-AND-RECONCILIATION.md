# Reports and reconciliation

This document records the ageing, bank-reconciliation and data-validation
behaviour implemented in `app/server/enhance.js` and `app/server/tools.js`, and
what was verified with the isolated SQL.js test suite.

## Receivables / payables ageing

`GET /api/reports/ageing?company_id=<id>&as_of=YYYY-MM-DD` (company-scoped by the
session guard) returns:

- `receivables` and `payables`: one row per party with `buckets` for
  `0-30`, `31-60`, `61-90`, `91-180` and `180+`, plus `advance`, `oldest_days`,
  `oldest_bucket` and net `balance`.
- `data`: a flat receivable/payable list used by the Outstanding Money page.
- `summary`: combined bucket totals, `receivable_buckets`, `payable_buckets`,
  `total_receivables`, `total_payables` and `net_position`.

Semantics:

- Each voucher movement is a bill (positive in the party's natural direction)
  or a settlement. For debtors a bill is a debit; for creditors a bill is a
  credit. This is why creditor balances now appear as payables instead of being
  filtered out.
- Opening balances are aged from the company's `books_beginning_from` date and
  are skipped when `as_of` precedes that date.
- Settlements are pooled and applied to the oldest bills first. Bills that
  remain are bucketed by their own voucher date. Unapplied settlements are
  reported as `advance` and reduce the party balance.
- Cancelled vouchers and vouchers after `as_of` are excluded. `as_of` is
  validated; the previous hard-coded "everything in 0-30" table is gone.

## Bank reconciliation

- `GET /api/bank-recon` returns statement lines plus a signed summary:
  `statement_net`, `reconciled_net` and `unreconciled_net` (money in positive,
  money out negative).
- `GET /api/bank-recon/summary?as_of=YYYY-MM-DD` compares each bank/cash
  ledger's book balance with its statement lines: `book_balance`,
  `statement_net`, `reconciled_net`, `unreconciled_net`, `difference` and
  unreconciled counts, plus totals and unassigned statement lines.
- `GET /api/bank-recon/:id/candidates` ranks vouchers for one statement line by
  date distance and amount difference.
- `POST /api/bank-recon/auto-match` matches each line only when exactly one
  voucher candidate exists. Matching uses the **bank ledger leg** of the
  voucher (`debit - credit`), not the whole-voucher total, which is always zero
  for a balanced voucher. Already-matched vouchers are excluded.
- `PUT /api/bank-recon/:id/match` still allows a manual match or a deliberate
  "reconciled without voucher" mark.

The UI now opens a candidate dialog instead of asking for a raw voucher ID, and
shows book balance, statement net, reconciled/unreconciled values and the
book-versus-statement difference.

## Data validation scanner

`GET /api/tools/validate` is read-only and reports stable issue types with a
severity, message and up to five samples:

| Check | Type |
|---|---|
| Posted vouchers with debit ≠ credit | `unbalanced_vouchers` |
| Vouchers with fewer than two entries | `vouchers_with_single_entry` |
| Ledgers pointing at a missing/foreign group | `ledgers_without_group` |
| Entries referencing a missing or another company's ledger | `entries_outside_company` |
| Negative amounts or both debit and credit set | `invalid_entry_amounts` |
| Duplicate voucher numbers | `duplicate_voucher_numbers` |
| Missing/unparseable voucher dates | `invalid_voucher_dates` |
| Negative opening balances | `negative_opening_balances` |
| Opening debit ≠ credit | `opening_balance_mismatch` |
| Opening + posted movements ≠ zero | `trial_balance_mismatch` |
| Duplicate customer/supplier codes | `duplicate_party_codes` |
| Stock movements across company boundaries | `stock_movements_outside_company` |
| Negative on-hand stock | `negative_stock` |

The response also includes `trialBalance: { difference, balanced }`. The
Utilities page shows the message and samples for each issue. Duplicate ledger
detection now groups in JavaScript so a ledger named `Retail, South` is not
split on its comma.

## Verification

Run from `app/server`:

```
npm.cmd test
```

`test/reports.test.js` covers bill-level ageing (FIFO settlement, creditor
sign, advances, cancelled/future exclusion, earlier `as_of`) and bank matching
(the bank ledger leg, ambiguity, summary totals). `test/tools.test.js` covers a
clean company, every validation category, and comma-containing duplicate
ledger names. `node --check` passes for the changed server and browser files.

Not verified here: a live browser session against an unlocked encrypted
database (Google sign-in is required by the running server), and the
migration/restore rehearsal on a copy of the encrypted production database.
