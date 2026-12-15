# NexField Relay — architecture

## Offline-first flow

```text
server scope → encrypted device queue → local event log → sync cursor
                                      ↓
                              conflict resolver
                                      ↓
                          approved source update
```

Every local event has a device-scoped ID, source version, event time, actor,
operation, and payload hash. The server accepts an event once, returns the
canonical outcome, and keeps rejected events visible for review.

## Conflict rules

- Read-only source changes are refreshed before a work session starts.
- Quantity counts never overwrite a newer source version silently.
- A mismatch creates a conflict; it does not auto-average two numbers.
- Supervisor approval is required for adjustments above a configured threshold.
- A successful sync is acknowledged per event, not inferred from a page refresh.

## Scale path

Start with a local web/PWA client and a small sync API. Move high-volume scan
events through an outbox worker only after the pilot shows the need. Use QR
labels as a low-cost interface, not as the product moat; the moat is reliable
event handling, permissions, and discrepancy history.
