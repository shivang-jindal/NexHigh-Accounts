# NexLedger Verify — architecture

## Workflow states

`planned → in_progress → ready_for_review → approved → locked`

Reopening a locked period requires a privileged action, a reason, and a new
review task. A task can be reassigned, but the history of ownership is retained.

## Data model

- `close_periods`: tenant, period, status, owner, reviewer, lock decision.
- `close_tasks`: control type, threshold, expected completion, current state.
- `close_observations`: measured value, comparison value, variance, explanation.
- `close_evidence`: reference type/id, content hash, retention policy.
- `close_approvals`: actor, decision, timestamp, reason, request ID.
- `close_exports`: manifest hash, export version, generated-at, download audit.

## Integration boundary

Adapters import balances and transaction references from NexHigh Accounts or a
CSV source. The adapter normalizes identifiers but never mutates the source.
The verify database keeps a source cursor and import checksum, making repeated
imports safe and traceable.

## Scale and compliance posture

Use tenant-scoped row-level authorization in the application layer and database
constraints for ownership. Keep evidence metadata separate from file content.
Export manifests are deterministic so unchanged data produces the same hash.
Retention and deletion policies are explicit per tenant.
