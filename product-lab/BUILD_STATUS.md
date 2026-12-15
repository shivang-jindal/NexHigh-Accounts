# Nex Product Lab — build status

The product lab now contains executable, dependency-free vertical slices and a
local HTTP service. These are deliberately small domain cores, not pretend
production SaaS deployments.

## Built and tested

### NexFlow Exchange

- Versioned order snapshot creation.
- Seller publish and buyer confirmation.
- Cross-tenant access checks.
- Idempotent writes by tenant and request ID.
- Short-ship, damage, substitution, wrong-item, and late-delivery cases.
- Handoff evidence records.
- Explicit close gate: at least one handoff and no open discrepancy.
- Deterministic audit-pack manifest hash.

### NexLedger Verify

- Close period lifecycle: planned → in progress → review → approved → locked.
- Close task and variance observation model.
- Material variance explanation gate.
- Evidence attachment with SHA-256 content identity.
- Submit is blocked when a material observation has no evidence.
- Assigned-reviewer approval.
- Admin lock and reasoned reopen.
- Deterministic close-pack manifest hash.

### NexField Relay

- Device registration with scoped item access.
- Idempotent offline event enqueue.
- Source-version conflict detection.
- Automatic application of small count changes.
- Supervisor approval for material changes.
- Operator/supervisor retry flow that creates a new event from the current
  source version and preserves the superseded event.
- Visible sync state and pending queue status.

### New independent candidates

#### NexRepair Desk

- Intake through diagnosis, customer approval, repair, ready-for-collection,
  and collected states.
- Estimate approval is explicit and customer-scoped.
- Completion records a technician note and exposes a warranty-review boundary.

#### NexPermit

- Tracks inspections, renewals, certificates, insurance, and other dated
  obligations without pretending to make a legal decision.
- Evidence attachments are content-addressed with SHA-256 hashes.
- Tenant-scoped dashboard classifies obligations as overdue, due soon, or on
  track as of an explicit date.

#### NexShare

- Registers shared equipment and prevents overlapping reservations.
- Checkout and return create an auditable custody trail.
- Damaged or missing returns automatically place the asset into maintenance;
  release requires a manager/operator action.

### Hardware-software foundation

- Three executable device profiles for Sentinel, Leak Guard, and Power Watch.
- Sensor payload validation and transparent threshold alerts.
- HMAC-signed telemetry envelopes with monotonic sequence numbers.
- Offline queue and reconnect drain behavior.

### Local service layer

- `server.js` exposes all six product slices over HTTP.
- Header-based tenant and role context is required for every request.
- JSON errors, idempotency keys, and source-pack endpoints are covered by an
  HTTP integration test.

### Next build stage

- Transactional SQLite snapshot persistence with schema versioning, WAL mode,
  reload tests, and backup snapshots.
- First-run administrator setup, salted scrypt password hashes, expiring bearer
  sessions, logout, and administrator-created users.
- The service now serves a browser console at `/`.
- The browser console now signs in before showing product workflows.
- Browser console covers order handoff, close review, offline relay sync, and
  the hardware telemetry boundary.
- Static asset delivery is covered by the HTTP integration test.
- Repair, permit, and shared-equipment route smoke flows are covered by the
  HTTP integration test.
- All six domain stores can reload their maps, audit events, and idempotency
  records through the local persistence boundary.

## Not claimed as complete

- Cloud deployment, monitoring, billing, mobile clients, device firmware, and
  production compliance are not complete yet. SQLite is now the local durable
  store, but the service still needs a production database topology, secret
  management, rate limiting, and operational backups before internet exposure.
- NexField Relay is software-only at this stage; no hardware has been ordered or
  fabricated.
- The product-lab test suite proves domain behavior only. It is not a customer
  pilot or a production security certification.

## Run

```text
cd product-lab
npm.cmd test
```

Current verification: **12/12 product-lab tests passing**.
