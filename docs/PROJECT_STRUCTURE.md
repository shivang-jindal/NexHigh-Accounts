# NexHigh Accounts — project structure

This repository is the working implementation of the NexHigh Accounts wholesale
accounting product. The runtime layout is intentionally preserved because the
launcher, encrypted data path, and static server depend on it.

```text
NexHigh Accounts/
├── app/
│   ├── server/                 # Express API, encrypted DB facade, migrations
│   │   ├── server.js           # authentication, static serving, module wiring
│   │   ├── modules.js          # accounting, orders, inventory and domain APIs
│   │   ├── inventory.js        # stock item masters and batch inventory
│   │   ├── operations.js       # read-only operations control tower
│   │   ├── enhance.js          # dashboards, alerts, reconciliation and reports
│   │   └── test/               # isolated SQL.js API regression tests
│   └── web/                    # static SPA, styles, and route-level UI
│       ├── app.html
│       ├── js/app.js
│       └── css/style.css
├── data/                       # encrypted local database and checksums
├── docs/
│   ├── architecture/           # system boundaries and data ownership
│   ├── operations/             # runbooks, control-tower semantics, release checks
│   └── product/                # product decisions and scope
├── product-lab/                # future scalable products; not production modules
└── start.bat                   # local launcher
```

## Ownership boundaries

- `vouchers` remain the accounting source of truth.
- `stock_journal` and `stock_movements` remain the inventory source of truth.
- `wholesale_orders` is an operational workflow layer linked to those records.
- `operations.js` is read-only and derives metrics; it does not write a second
  ledger or silently mutate orders.
- `product-lab/` contains separately scoped product hypotheses. A lab project
  is not considered part of the committed 3-hardware + 3-software portfolio
  until it passes discovery, feasibility, and pilot gates.

## Safe extension rule

New features should be additive, company-scoped, covered by an isolated test,
and documented with their source-of-truth and failure behavior. Moving existing
runtime files is deferred until a migration can be tested against a copy of the
encrypted database and both launcher paths.
