# NexField Relay — validation

Shadow one receiving shift and one dispatch shift. Record interruptions, manual
re-entry, duplicate scans, and the point at which operators stop trusting a
device.

Prototype with ten scripted offline scenarios: airplane mode, app restart,
clock drift, duplicate event, partial sync, revoked user, changed source
quantity, low battery, expired scope, and server rejection. The pilot passes
only when all scenarios leave a visible, recoverable state.

Do not order custom hardware in this phase. If the software cannot make the
workflow reliable on existing devices, a new enclosure will not solve the
underlying problem.
