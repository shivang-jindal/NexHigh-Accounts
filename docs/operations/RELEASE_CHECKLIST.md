# NexHigh Accounts release checklist

## Before a pilot

- Create an encrypted backup and verify its checksum.
- Rehearse restore on a copy of the database.
- Rotate any credentials ever exposed in old launchers or documentation.
- Confirm `ALLOWED_ORIGINS` is explicit and the server remains bound to localhost.
- Run `npm.cmd test` from `app/server`.
- Review the Operations Control Tower against known order, stock, and ledger
  totals; record any intentional differences.

## Before a production deployment

- Run the full migration against a copy of the encrypted database.
- Complete accountant review for tax posting, returns, and credit-limit overrides.
- Verify cloud sync in a real non-production account if enabled.
- Confirm backups are restorable without relying on a plaintext master password.
- Capture a rollback point and a named operator for incident response.

## Evidence currently available

The local regression suite covers the wholesale lifecycle, the control tower,
bill-level ageing, bank reconciliation matching/summary and the data-validation
scanner against isolated SQL.js databases. It does not prove a live cloud
integration, statutory filing, external label printer, or customer pilot.
See `docs/operations/REPORTS-AND-RECONCILIATION.md` for the exact semantics and
covered cases.
