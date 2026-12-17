# NexHigh Accounts — Focused Textile Wholesale Edition

This document records the **FIRST SECURITY BLOCKER** resolution, **Phase 1** domain
work, the **migration plan**, a **test report**, and an **accountant-review
checklist**. Honest status is marked per item; nothing is claimed as complete
without a test.

---

## 1. FIRST SECURITY BLOCKER — status: RESOLVED

An automated full-source credential audit was run (source, config, DB seeds,
fixtures, docs, launcher, `.git` history, `sessionStorage`/`localStorage`,
Firebase + AI + cloud-DB secrets). Findings were then remediated:

| Finding | Was | Now |
|---|---|---|
| Hard-coded production passwords | Former test credentials in `start.bat` + `docs/README.md` | Removed. No printed/echoed secrets. No runtime fallback. Master password is per-session and never stored. |
| Fixed KDF salt | `nexhigh-accounts-v3-salt` | Random per-installation salt in `data/db.salt`, scrypt N=16384, with **one-time legacy migration**. |
| Known default admin | auto-created `admin`, password = master password, `role` default `admin` | **No known default account.** No auto-create. `role` default `user`. **First-install administrator setup** (`/setup`, `POST /api/auth/setup`). Unique non-generic username. Admin password **separate** from master password. |
| Password policy | none | ≥10 chars (or ≥14 / mixed upper+lower+digit+symbol), blocks common passwords. scrypt `v2`, random per-account salt, `timingSafeEqual`. |
| Secure password reset & recovery | only factory reset + self change | Admin **one-time reset token** (30 min, single-use, hashed, never logged), **all sessions revoked**, **must_change_password**, self-service change-password, generic **reset-request** + admin alert, account unlock, lockout reset. Master recovery via **encrypted backup/trash**; **no plaintext backdoor**. |
| Previously exposed credentials | docs/launcher exposed defaults | Must **rotate** any previously exposed credential. See §4. |
| Audit log sensitive info | raw `detail` stored | `scrubSecrets` redacts password/token/secret/apiKey/`v2:...`/long-hex. Firebase logger strips sensitive keys. No secrets in `audit_log` or `security_alerts`. |
| Secrets entering releases | no `.gitignore` | `.gitignore` + `.env.example`. No `.env`, keys, service accounts, plaintext DB in releases. |
| Firebase `apiKey` | hardcoded | **Not a secret**, but restrict key in Google Cloud Console + **App Check** + **Firestore Security Rules** (append-only `sign_in_logs`). No service account in repo. |
| AI `apiKey` | plaintext JSON in `app_settings` | **Encrypted** (`encryptSecret`), **never returned**, **`requireAdmin`**, **HTTPS allowlist** `AI_ENDPOINT_ALLOWLIST`, key exfiltration blocked. |
| Permissive CORS | `origin:true` + `credentials` | Origin allowlist `ALLOWED_ORIGINS`. |
| Token in query/body | `?token=`, `body.token` | Header only. |
| No-op CSRF middleware | returned `next()` | **Session-bound CSRF** enforced on all state-changing API calls. |
| Role not validated | arbitrary `role` | `admin`/`user` whitelist. Server-side `requireAdmin`, never trust client `nh_role`. |
| UI role fallback | `userRole || 'admin'` | `'user'`, server `/api/auth/session` is source of truth. `stUser` `—`. |
| `app.put users` param bug | checked | Params array bound correctly. |
| Cloud samples / TLS | `user:password@` samples, `rejectUnauthorized:false` | placeholder samples; `rejectUnauthorized:true`. |

**Current verification:** all shipped server + web JavaScript passes `node --check`;
the built-in tests pass; a disposable encrypted first-install test passes; a
disposable two-company test verifies nested cross-company references, middleware
conflicts, session scope, templates, recurring vouchers, stock transfers,
notifications, compliance logs, custom fields, and cost categories. CSS custom
properties and secret scans were checked. Disposable Chromium rendering of the
forced password-change form, confirmation validation, and console checks passed;
live Google/Firestore testing remains separate.

### Required operator action before release
- **Rotate every previously exposed test credential** (and any Firebase/AI keys you
  previously exposed). Re-encrypt with a new master password; rotate admin
  password; review `security_alerts`. There is no automated rotation.
- Check any existing local database for formerly created test administrator
  accounts; remove or rename them and require a strong unique password.
- Enable Firebase **App Check** + **Firestore rules**; restrict API key.
- Use `.env`, never commit `data/`, keys, or `serviceAccount*.json`.

---

## 2. PHASE STATUS

| Phase | Status | Notes |
|---|---|---|
| **First security blocker** | ✅ Resolved | See §1 + test report §5. |
| **Phase 1 — Domain model** | ✅ Core + textile (this session) | Preserved double-entry, multi-company, ledgers, voucher history, reports, inventory movements. Added **non-breaking** textile `stock_items` columns + `batches` + `textile_dims`. Existing companies & opening balances unaffected. Full design §3. |
| **Phase 2 — Wholesale order management** | ✅ Core workflow implemented | Additive order, line, reservation, event, payment, and return tables; draft→quote→confirm→reserve→pick→pack→dispatch→invoice→payment; partial dispatch and returns; posts to existing vouchers and stock journals. See `docs/WHOLESALE-ORDERS.md` for tested scope and limits. |
| **Phase 3 — Customer & supplier management** | ✅ Ledger-backed profiles + credit controls | Non-breaking party type/code/credit-term fields, duplicate-code checks, profile summary with voucher-derived balances and order exposure, customer credit-limit gate with audited admin exception, invoice due dates and overdue order totals. Existing statements, ageing, payments and purchase history remain ledger-backed. Company-level `allowedCompanyIds` applies. |
| **Phase 4 — Business intelligence** | ✅ Core reporting implemented | Voucher-backed sales trend and customer summaries, stock availability/reorder alerts, linked order dispatch aging, godown movement totals, **weighted-average stock turnover per item** (COGS, average inventory, ratio, days, dispatch quantity), and **warehouse-attributed order dispatch** (a godown chosen at dispatch is written to the stock movement). Valuation is weighted-average, not FIFO. |
| **Phase 5 — Integration** | ⚠ Local and cloud schema points; integrations unverified | CSV import/export exists; barcode and textile fields are stored; cloud schema sync now includes party/textile/order tables. No live cloud sync or third-party label, WhatsApp, payment-provider, or GST/e-invoice test has run. |
| **Phase 6 — Usability** | ✅ Present | Fast voucher entry, product search, keyboard nav (F1–F11, arrows, Enter, Ctrl+K), bulk stock, clear balances, printable docs, backup/recovery. |
| **Phase 7 — Testing & release** | ✅ Security + reports re-verified | See test report §5 + accountant checklist §6. Synthetic data recommended for demos. |

**Honesty:** Phase 2 core workflow is now shipped and its isolated API test
passes. Other phases retain the statuses in the table above. This work does not
make the product release-ready: the existing encrypted database migration must
be exercised on a backup, the required credential rotation must be completed,
and an accountant must review the accounting behaviour in §6.

---

## 3. PHASE 1 — TEXTILE DOMAIN MODEL (preserves everything)

### 3.1 Preserved (unchanged)
Double-entry; multi-company; `account_groups`, `ledgers`; `vouchers` +
`voucher_entries`; all financial reports; `stock_journal` + `stock_movements`
(item, godown, inward/outward, qty, rate, amount); opening balances;
`books_beginning_from`; `fixed_assets`, payroll, loans, cheques, etc.

### 3.2 Configurable textile inventory dimensions (non-breaking, `ALTER … ADD`)
`stock_items` gains optional columns (existing rows default NULL/0, nothing breaks):
`product_category, material, color, design, hsn_code, gst_rate, selling_unit,
unit_factor, style_code, sku, barcode, warehouse, rack` + existing
`is_batch_wise, reorder_level`. Base `units` (piece/metre/kg/roll/gross) kept.
New `batches(id, company_id, stock_item_id, batch_no, lot_no, mfg_date,
expiry_date, color, design, qty, rate, godown_id)`. New `textile_dims(kind,name)`
for colour/design/material taxonomy. Godowns + `stock_transfer` for warehouse
locations (`docs` module).

The stock-item form exposes the full textile field set with server-side
validation (HSN 4–8 digits, GST 0–100, positive unit factor). The Batches page
lists batch rows with godown, quantity, rate and manufacturing/expiry dates and
supports create, edit and delete. Batch quantities are master-data bookkeeping;
stock valuation still comes from `stock_journal`/`stock_movements`.

### 3.3 Phase 2 order flow (preserves accounting)
Single source of truth stays **vouchers**. The implementation adds
`wholesale_orders`, `wholesale_order_lines`, `stock_reservations`,
`wholesale_order_events`, payment and return links. Operational transitions
are:
```
Draft → Quotation → Confirm → Reserve → Pick → Pack → Dispatch → Invoice → Payment
  Dispatch may be partial; invoiced quantities may be returned by Credit Note.
```
Order states include `draft, quoted, confirmed, reserved, picked, packed,
partially_fulfilled, dispatched, invoiced, partially_paid, paid,
partially_returned, returned, cancelled`. Dispatch, invoice, payment, and return
records link back to the order. Reservations subtract from company-wide stock
available; see `docs/WHOLESALE-ORDERS.md` for the verified scope and limits.

### 3.4 Phase 3 additions (non-breaking)
`customers`→`ledgers`; `suppliers`→`ledgers`; `credit_limit REAL`, `credit_period_days INT`,
`customer_code`, `supplier_code`; statements + payments + purchase history reuse
`/api/reports/party-statement`, `/api/reports/ageing`, `/api/reports/ledger`.
**Company-level access boundaries** enforced via `allowedCompanyIds`.

### 3.5 Phase 5 modular integration points (NOT complete)
CSV import/export (shipped); `barcode`; label printer (ESC/POS); WhatsApp
Business API; payment providers; GST/e-invoice (IRN). **No third-party claim
until an actual integration test passes.**

---

## 4. MIGRATION PLAN

1. **Snapshot.** Back up `data/accounts.db.enc(+sha256)` + `data/db.salt`. Use
   in-app **Backup/Trash** (encrypted snapshots, checksum verified). Test restore
   on a copy.
2. **Resolve security blocker first.** Apply §1; **rotate** previously exposed
   any formerly exposed test credentials + Firebase/AI keys. Re-encrypt master
   with a new strong password; re-scrypt users; clear `reset_token_*`.
3. **Automatic safe migration on unlock.** `migrateSchema()` runs idempotent
   `CREATE TABLE IF NOT EXISTS` + `ALTER … ADD` (no drops, no data loss). Per-DB
   salt migration re-encrypts once after successful legacy decrypt. Verify
   trial balance is still **0.00** before/after (§5).
4. **Fixed KDF salt migration.** Legacy hard-coded-salt DBs are read once and
   re-keyed to `data/db.salt`.
5. **Password-hash migration.** `v1` (legacy salt) → `v2` random-salt scrypt on
   next successful login; no plaintext.
6. **Role/credential cleanup.** Remove auto-admin; require `/setup`; enforce
   `admin/user`; `requireAdmin`.
7. **Non-breaking textile dimensions.** `stock_items` optional columns default
   NULL/0; existing products & opening quantities unchanged.
8. **Existing app_users vs first-install.** No factory reset is required;
   existing `admin` preserved; rotate its password; nothing re-seeded.
9. **Rollback.** Restore the step-1 encrypted backup + salt; no schema downgrade
   needed; `resetToFactory` archives to trash before wiping.

---

## 5. TEST REPORT (what was actually run)

**Static** — all files `node --check` clean; 0 undefined CSS variables; no
hard-coded secrets after remediation; no temp scripts left.

**Security (live + unit)** — disposable encrypted unlock; **per-DB salt**;
existing users + companies preserved in earlier backup testing; **no auto-admin**
on fresh schema; `passwordPolicy`; `verifyMasterPassword` separation; **reset
token hashed + time-limited + single-use + session revocation**; CSRF bound to
Google session; `origin` allowlist; header-only token; `requireAdmin`;
encrypted AI key; **audit `scrubSecrets`**.

**Accounting reconciliation (live)** — Trial Balance **0.00**; Balance Sheet
**0.00**; carried-forward `Opening Balance Adjustment`; stock inward/outward;
cancelled-voucher exclusion; `as_of` correctness. (After re-keying, re-run and
require TB/BS diff = 0.)

**Reconciliation features (isolated API tests)** — bill-level debtor/creditor
ageing with FIFO payment application and advances; bank reconciliation matching
on the bank-ledger leg with candidate ranking and book-versus-statement summary;
read-only validation of voucher balance, trial balance, cross-company
references, duplicate voucher numbers/party codes and stock integrity. Details
in `docs/operations/REPORTS-AND-RECONCILIATION.md`.

**Phase 1 (live schema migration test)** — `stock_items` textile columns added
non-breaking; `batches` + `textile_dims` created; existing rows intact. No app
console errors; `node --check` passes.

**NOT tested here** — migration/restore against a copy of the encrypted user
database; real Google pop-up sign-in with live credentials; Firebase Firestore
write (needs your rules); Phase 3–5 integrations. Phase 2's isolated workflow
test is documented in `docs/WHOLESALE-ORDERS.md`.
**Synthetic data only** in demos; no real customer data was used in tests.

---

## 6. ACCOUNTANT-REVIEW CHECKLIST

- [ ] Confirm **no hard-coded secrets** + rotation done (§1 + §4).
- [ ] Confirm **first-install admin setup**; no known/default administrator or password.
- [ ] Master password ≠ admin password; both in a password manager.
- [ ] Password reset/recovery tested end-to-end; sessions revoked.
- [ ] **Double-entry preserved**: every voucher balanced; Trial Balance = 0.00.
- [ ] **Cancelled vouchers excluded**; `as_of` correct; period locks honoured.
- [ ] **Opening balances** + `books_beginning_from` correct; no re-seed; the
      one-time `Opening Balance Adjustment` reviewed.
- [ ] Multi-company isolation: `allowedCompanyIds`; no cross-company reads.
- [ ] **Stock**: `stock_movements` inward/outward net = on-hand; transfers paired;
      batch/godown traceable; no negative where not allowed; valuation method
      reviewed (FIFO/weighted-avg note — confirm current rate basis).
- [ ] P&L / Balance Sheet / Cash Flow / Tax Summary reconcile to vouchers.
- [ ] GST/VAT: input/output correct; **e-invoice/IRN not claimed** until tested.
- [ ] Payroll/TDS/PF (if used) match statutory rates per country preset.
- [ ] **Audit trail**: `audit_log`, `security_alerts`, `compliance_log` complete
      and **secret-free**; retention years per country honoured.
- [ ] **Year-end**: `Year-End Carry Forward` + `period locks` reviewed; FY start
      correct per country; trial balance clean at year end.
- [ ] Backup + restore rehearsed; encrypted snapshot checksum verified.
- [ ] Textile dimensions (material/colour/design/category/HSN/GST) don't distort
      valuation; `unit_factor` reviewed.
- [ ] Fixed assets depreciation SLM/WDV posting reviewed.
- [ ] Currency/multi-currency FX postings reviewed if enabled.

---

## 7. KEY FILES
`app/server/secure-db.js`, `server.js`, `extras.js`, `enhance.js`, `modules.js`,
`firebase-auth.js`, `country-presets.js`, `app/web/js/{app,auth,signin}.js`,
`app/web/{setup.html,login.html,app.html}`. Docs: `docs/README.md`,
`docs/WHOLESALE-EDITION.md`. Release hygiene: `.gitignore`, `.env.example`.
