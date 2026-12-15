# Nex Product Lab local API

Run `npm.cmd start` from `product-lab`. The service listens on `127.0.0.1:4310`
by default, serves the browser console at `/`, and persists to `product-lab/data`
unless `NEX_LAB_DATA_DIR` is set. Tests pass in-memory stores explicitly.

Persistence files are schema-versioned JSON snapshots. A `.bak` copy is written
when an existing snapshot is replaced. This is appropriate for a local prototype;
it is not yet a concurrent multi-user database.

The current server uses a transactional SQLite snapshot database at
`data/nex-lab.sqlite`. Existing JSON snapshots are read once and migrated into
SQLite when a matching snapshot is first opened. The `.json` files remain as
manual recovery inputs until they are intentionally retired.

## Authentication

```text
GET  /api/auth/status
POST /api/auth/setup       # first local administrator only
POST /api/auth/login
GET  /api/auth/me
POST /api/auth/logout
POST /api/auth/users       # administrator only
```

Normal persisted-server requests use `Authorization: Bearer <session-token>`.
Header identity mode is enabled only for in-memory tests created without a data
directory. Passwords are stored as salted scrypt hashes; raw passwords are not
written to the user file.

Every request must include:

```text
x-tenant-id: the caller's tenant
x-user-id: the caller's stable user ID
x-role: the caller's role
```

State-changing requests may include `x-request-id`; repeated requests with the
same tenant and request ID return the original result.

## NexFlow Exchange

```text
POST /api/exchange/orders
POST /api/exchange/orders/:id/publish
POST /api/exchange/orders/:id/confirm
POST /api/exchange/orders/:id/discrepancies
POST /api/exchange/discrepancies/:id/resolve
POST /api/exchange/orders/:id/handoffs
POST /api/exchange/orders/:id/close
GET  /api/exchange/orders/:id/audit-pack
```

## NexLedger Verify

```text
POST /api/close/periods
POST /api/close/periods/:id/start
POST /api/close/periods/:id/tasks
POST /api/close/tasks/:id/observations
POST /api/close/tasks/:id/evidence
POST /api/close/periods/:id/submit
POST /api/close/periods/:id/approve
POST /api/close/periods/:id/lock
POST /api/close/periods/:id/reopen
GET  /api/close/periods/:id/close-pack
```

## NexField Relay

```text
POST /api/relay/items
POST /api/relay/devices
POST /api/relay/devices/:id/events
POST /api/relay/devices/:id/sync
POST /api/relay/events/:id/approve
POST /api/relay/events/:id/retry
GET  /api/relay/devices/:id/status
```

## NexRepair Desk

```text
POST /api/repair/jobs
POST /api/repair/jobs/:id/diagnose
POST /api/repair/jobs/:id/approve
POST /api/repair/jobs/:id/start
POST /api/repair/jobs/:id/complete
POST /api/repair/jobs/:id/collect
GET  /api/repair/jobs/:id/warranty
```

## NexPermit

```text
POST /api/permit/obligations
POST /api/permit/obligations/:id/evidence
POST /api/permit/obligations/:id/complete
GET  /api/permit/dashboard
GET  /api/permit/obligations/:id/status
```

## NexShare

```text
POST /api/share/assets
POST /api/share/reservations
POST /api/share/reservations/:id/checkout
POST /api/share/reservations/:id/return
POST /api/share/assets/:id/maintenance
POST /api/share/assets/:id/release
```

All six product stores use the local persistence layer when the service is
started with its default data directory. The three new candidates now persist
their domain maps, audit events, and idempotency records through the same
SQLite snapshot boundary.
