# NexRepair Desk — architecture

`service_jobs` is the aggregate root. Its state changes are append-only events;
the current state is a read model that can be rebuilt.

```text
intake → diagnosing → awaiting approval → approved → in repair → ready → collected
```

The estimate is a versioned customer-facing proposal. Parts and labor are
captured as values at approval time; later catalog changes cannot rewrite a
historical estimate. Warranty eligibility is a date-based signal, while the
approval decision remains explicit.

Evidence should eventually use encrypted object storage with hashes in the
database. Customer access is limited to jobs whose `customerId` matches the
authenticated subject.
