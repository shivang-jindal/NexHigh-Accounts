# NexPermit — architecture

The system models obligations rather than generic tasks. Each obligation has a
due date, renewal window, accountable owner, authority reference, and evidence
collection. Status is derived for an as-of date so dashboards are reproducible.

```text
open → in_review → complete
  └──────────────→ overdue / renewal window (derived signals)
```

Evidence is content-addressed. The database stores metadata and SHA-256 hashes;
future file storage can use encrypted object storage with retention policies.
Reminder delivery should be an outbox consumer, not a side effect hidden in a
page load.
