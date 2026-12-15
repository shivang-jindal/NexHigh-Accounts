# Hardware-software foundation

This simulator is the first safe build step for the three hardware concepts:

- `nexstore-sentinel`: door and temperature telemetry for a stockroom.
- `nexleak-guard`: water detection and battery health.
- `nexpower-watch`: voltage and current threshold monitoring.

It deliberately uses no network, purchase, or real electrical work. It proves
the software contract that a future ESP32-class device could implement:

1. Validate a sensor payload against a product profile.
2. Attach a monotonic sequence and device timestamp.
3. Derive transparent threshold alerts.
4. Sign the canonical payload with a device secret.
5. Queue readings while offline and drain them after reconnect.

The simulator is not a safety-certified controller. Never connect experimental
electronics to mains power or rely on these thresholds for a life-safety system.
