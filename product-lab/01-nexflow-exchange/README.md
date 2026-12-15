# NexFlow Exchange

NexFlow Exchange is a controlled order handoff network for small wholesalers and
their repeat customers. It makes the space between “order accepted” and “goods
received” explicit: shared line-level confirmations, substitutions, short-ship
records, proof of handoff, and a clean discrepancy clock.

This is not a marketplace and not a chatbot. The product earns trust by making
responsibility and evidence visible.

## Target users

- Wholesale operators handling repeat B2B orders by phone, spreadsheet, or chat.
- Buyers who need to confirm quantities and substitutions before dispatch.
- Warehouse and delivery staff who need a fast, low-bandwidth handoff screen.

## MVP

- Invite-based buyer/seller workspaces with explicit company membership.
- Order snapshot with immutable line revisions and a confirmation deadline.
- Substitution, short-ship, and damage reason codes.
- Delivery handoff record with timestamp, actor, device label, and attachments.
- Discrepancy case with owner, due date, status, and resolution evidence.
- Exportable audit pack linked to the original NexHigh order number.

## Success measures

- 30% reduction in “where is my order?” contacts during the pilot.
- 90% of dispatched orders receive buyer confirmation or an explicit exception.
- Median discrepancy resolution time below two business days.
- No cross-tenant order exposure in an access-control test.

## Deliberate non-goals

No open marketplace, no payment custody, no automatic legal-liability decision,
and no autonomous inventory adjustment. Accounting remains in the source system.
