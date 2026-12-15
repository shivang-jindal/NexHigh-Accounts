# NexField Relay

NexField Relay is an offline-first field and stockroom workflow for receiving,
counting, picking, and handing over goods when connectivity is unreliable. It is
the practical bridge between NexHigh Accounts and the people who do the
physical work.

The first release is software-only. Optional QR labels and future Nex hardware
remain hypotheses and are not part of the committed hardware portfolio.

## Target users

- Stockroom operators receiving textile or wholesale goods.
- Sales or delivery staff who need a reliable handoff record.
- Supervisors who need exception queues rather than another spreadsheet.

## MVP

- Device-local encrypted work queue with explicit download scope and expiry.
- QR/barcode scan or manual item lookup with line-level quantity capture.
- Offline receipt and handoff records with an append-only local event log.
- Conflict screen showing source quantity, counted quantity, and resolution.
- Supervisor approval for material adjustments.
- Sync health, retry queue, and exportable exception list.

## Success measures

- 95% of test scans complete in under five seconds on target devices.
- No silent loss of an offline event during forced close/reopen testing.
- 90% of counted discrepancies are resolved with a reason code.
- Supervisors can identify unsynced work without asking for screenshots.

## Deliberate non-goals

No autonomous stock correction, no device telemetry beyond sync safety, and no
hardware purchase until a software pilot proves the need.
