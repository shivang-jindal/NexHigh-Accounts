# NexShare — architecture

Assets and reservations are separate aggregates. Reservation overlap is checked
transactionally against active reservations. Checkout and return events retain
the borrower, condition, and note; a damaged or missing return automatically
blocks the asset for new reservations until an operator releases maintenance.

```text
available → reserved → checked out → returned
     ↑                              │
     └──────── maintenance ← damaged/missing
```

The first implementation uses UTC ISO timestamps. A production calendar adapter
should preserve the tenant timezone for display while storing UTC instants for
conflict checks.
