# Operations Control Tower

## Purpose

The control tower gives a wholesale operator one decision surface for the day:
which orders are late, what value is exposed, whether stock is at risk, how much
customer receivables are posted, and how much work has been posted today.

It is intentionally a derived read model. It does not replace double-entry
accounting, invent a forecast, or mark an order complete without using the
existing workflow endpoints.

## API contract

| Endpoint | Behavior |
|---|---|
| `GET /api/operations/overview` | Company-scoped KPIs and order pipeline. Optional `as_of=YYYY-MM-DD`. |
| `GET /api/operations/fulfillment-board` | Company-scoped order board. Optional `status`, `q`, and `as_of`. |
| `GET /api/operations/orders.csv` | Company-scoped operational order export with safe CSV quoting. |

The existing authentication middleware and company access checks run before all
three routes. Non-admin users still need the reports module access password when
their account is configured to require it.

## Metric semantics

- **Open order value:** wholesale orders excluding cancelled and returned states.
- **Overdue fulfilment:** an expected date before the selected as-of date,
  excluding cancelled, returned, and paid orders.
- **Stock risk:** items with a configured reorder level whose available quantity
  after active reservations is at or below that level. Negative stock is shown
  separately.
- **Receivables:** posted voucher movement on customer ledgers and ledgers in
  `Sundry Debtors`; this is not a cash forecast.
- **Dispatched progress:** `qty_dispatched / qty` from order lines. It is a
  fulfilment signal, not a valuation calculation.

## Failure behavior

Invalid dates are rejected by the existing API validation patterns. Empty data
returns an empty board with zero-valued KPIs. SQL errors pass through the global
JSON error handler and must be treated as a release blocker. CSV values are
quoted and double quotes escaped before transmission.
