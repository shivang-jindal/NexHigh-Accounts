# NexFlow Exchange — architecture

## Bounded contexts

```text
NexHigh order → exchange snapshot → buyer confirmation
      │                  │                  │
      └──────────── audit/event log ← discrepancy case
                               │
                         handoff evidence
```

The exchange stores a versioned snapshot, not a mutable mirror of accounting.
Each event carries `tenant_id`, `actor_id`, `entity_id`, `occurred_at`,
`request_id`, and a monotonic entity version. A retry with the same request ID is
idempotent.

## Initial data model

- `exchange_orders`: source reference, seller tenant, buyer tenant, state,
  confirmation deadline, current version.
- `exchange_order_versions`: immutable line and terms snapshots.
- `handoffs`: dispatch, carrier, receiver, location label, accepted time.
- `discrepancies`: reason code, affected lines, owner, SLA, resolution.
- `evidence_objects`: encrypted metadata, content hash, retention class.
- `exchange_events`: append-only event envelope for audit and replay.

## Scale and reliability

Start with a relational database and an outbox table. Publish events only after a
transaction commits. Consumers are idempotent and can rebuild read models from
events. Put attachments behind object storage with signed, short-lived URLs; do
not place binary content in the order table.

## Security

Tenant IDs are checked in every repository query. Buyer access is invitation and
role based. Evidence download requires a fresh permission check. Deletion is a
retention transition recorded as an event, not a silent row delete.
