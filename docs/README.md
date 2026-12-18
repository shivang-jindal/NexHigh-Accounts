# NexHigh Accounts

Local-first, encrypted, multi-user double-entry accounting for small and mid-sized
businesses, with textile inventory, wholesale order fulfilment, GST/VAT reporting
and an operations control tower.

This document is the operator manual. It covers installation, first run, daily
use, data safety, and troubleshooting. Deeper notes live in the other files under
`docs/` (see [Documentation map](#documentation-map)).

---

## 1. At a glance

| | |
|---|---|
| **Type** | Local web application (Express server + browser UI) |
| **Runs on** | Windows (launcher included); any OS with Node.js |
| **Address** | `http://localhost:4000` (localhost only by default) |
| **Storage** | Encrypted SQLite database in `data/` (AES-256-GCM at rest) |
| **Sign-in** | Google/Firebase gate → master password → user account |
| **Users** | Multiple accounts, admin and user roles, per-company access |
| **Tests** | `npm test` in `app/server` (17 isolated SQL.js regression tests) |
| **Version** | 3.0.0 |

---

## 2. Requirements

- **Node.js** (LTS) with npm.
- A modern browser (Chrome, Edge, or Firefox).
- A Google account, because the running server verifies a Google/Firebase
  sign-in before it accepts the master password. See `docs/FIREBASE.md` for the
  Firebase project setup.

No database server is required. The books are a single encrypted file under
`data/`.

---

## 3. Install and start

**Windows (recommended)**

1. Double-click `start.bat` in the repository folder.
2. The server starts and your browser opens `http://localhost:4000`.

**Any platform (manual)**

```
cd app/server
npm install        # first time only
node server.js
```

Then open `http://localhost:4000`.

**Optional environment variables**

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `4000` | HTTP port |
| `BIND_HOST` | `127.0.0.1` | Network interface; set explicitly for LAN access |
| `ALLOWED_ORIGINS` | localhost origins | Comma-separated CORS allow-list |
| `AI_ENDPOINT_ALLOWLIST` | provider defaults | Extra HTTPS endpoints for the AI assistant |

The server is local-first: it binds to `127.0.0.1` unless you deliberately change
`BIND_HOST`. Exposing it to a network is your decision and your responsibility.

---

## 4. First run

There is **no default account** and no factory password. On a fresh install:

1. **Google sign-in** verifies who is opening the app.
2. **Master password** — you choose it. It encrypts the database and is required
   on every start. It is never reused as a login.
3. **Administrator setup** (`/setup`) — choose a unique admin username and a
   strong password, different from the master password.
4. **Company setup** — name, country, currency, books-beginning date and tax
   details. The country preset seeds currency, financial year, tax rules and a
   chart of accounts.
5. **Sign in** with your administrator account.

Password rules for accounts: 10+ characters with upper/lower case, digit and
symbol, or 14+ characters. Common passwords are rejected.

> **Keep the master password safe.** It is not recoverable and there is no
> backdoor. Without it (and a backup), the encrypted data cannot be read.

---

## 5. Accounts, roles and access

Open **Settings → Users** (administrators only).

- **Admin** — manages users, security settings, cloud connections, master
  password, and has access to every company.
- **User** — works inside the companies granted to them. The tree and menus hide
  what they cannot use.
- **Company access** — per user, tick the companies they may open. Unticked
  companies are invisible to them.
- **Module restrictions** — per user, restrict Masters, Vouchers, Reports,
  Inventory, Payroll or Admin areas. A restricted module can optionally be
  protected by a second *data access password* that the user must enter.
- **Password reset** — an admin issues a one-time reset token (30-minute expiry,
  single use, all sessions revoked). Users can also change their own password
  from **Settings → Features & Settings** by entering the current one.
- **Automatic pause** — repeated failed sign-ins pause an account for a
  configurable window (default 5 attempts, 15 minutes). Admins can unlock
  immediately from **Security Alerts**.

---

## 6. The workspace

```
Title bar      menus: File · Masters · Vouchers · Inventory · Manufacturing · Reports · Settings · Help
Toolbar        quick actions, company picker, user chip
Gateway        navigation tree, grouped by module
Tabs           open pages; close with ×
Page area      heading, actions and content for the current page
Function bar   F-key shortcuts (customisable) and the AI assistant
Status bar     encryption state, company, page, feature count, user, clock
```

Useful navigation:

- **Ctrl+P** or the `+` tab opens the command palette: search pages, ledgers,
  vouchers and companies.
- **F3** switches company; **F11** opens Settings & features; **F1** lists the
  keyboard shortcuts; **Ctrl+K** customises the function bar.
- Clicking a ledger in search results opens its ledger report.

---

## 7. Daily workflow

**1. Masters** (once, then as needed) — account groups, ledgers, customers &
suppliers, voucher types, stock items, units, godowns, stock groups.

**2. Vouchers** (every transaction) — Receipt (F6), Payment (F5), Contra (F4),
Journal (F7), Sales (F8), Purchase (F9). Entries must balance before posting;
the register (Vouchers → Voucher Register) lists everything and opens any voucher
for review. Cancelling a voucher asks for confirmation first.

**3. Reports** (read what happened) — Trial Balance, Profit & Loss, Balance
Sheet, Day Book, Ledger, Group Summary, Stock Summary, Cash Flow, Tax Summary,
Ratio Analysis, Ageing, Compare Periods, GSTR-1, GSTR-3B, TDS and TCS summaries.
Each report respects the company and the reporting period shown on the page.

**4. Finance** — budgets, multi-currency rates, bank reconciliation, outstanding
money, day-end summary.

**5. Business modules** — fixed assets, payroll, loans & EMI, cheque register,
party statements, voucher import, stock transfer, year-end carry forward.

**6. Inventory** — stock items (with textile fields: SKU, barcode, HSN/GST,
material, colour, design, style, unit factor), batches by godown with rates and
expiry dates, manufacturing (BOM, production orders, work orders, job work).

**7. Wholesale orders** — draft → quote → confirm → reserve → pick → pack →
dispatch → invoice → payment → return, with stock reservation and linked
vouchers. The Operations Board summarises fulfilment, overdue commitments,
stock risk and receivables.

**8. Tools** — worksheets (Excel-like with formulas), audit trail, book health,
backup & recovery, utilities (currency converter, duplicate ledger check, data
validation), compliance log, favourite ledgers, preferences.

---

## 8. Data safety

**Encryption.** The database is encrypted at rest with AES-256-GCM. Account
passwords are scrypt-hashed with a per-account salt. Nothing in `data/` is stored
as plaintext. The database key is derived from the master password.

**What lives in `data/`**

| Path | Contents |
|---|---|
| `accounts.db.enc` | The encrypted books |
| `accounts.db.enc.sha256` | Checksum used to detect corruption |
| `db.salt` | Salt for key derivation |
| `trash/` | Encrypted snapshots moved here by restores and resets |

**Backups.** Use **Tools → Backup & Recovery** to save to disk, download an
encrypted backup, or restore a snapshot from the Trash. The Trash also keeps a
recoverable copy when data is replaced or reset, so a restore is reversible.
Copy backups off the machine regularly.

**Secure Vault.** File → Secure Vault (or the Settings panel) creates a portable
`.nexhigh-vault` file encrypted in *your browser* with AES-256-GCM and
PBKDF2-SHA256 (210,000 iterations). Share the file and the password separately.
Opening a vault is read-only until you explicitly import it, and importing
replaces the open company's data after an explicit confirmation.

**Cloud data sources.** Settings → Cloud Data Sources can copy the books to a
MongoDB, MySQL or PostgreSQL database for external reporting, or run the app on
one. The local encrypted database remains the source of truth; syncing is an
explicit action with its own confirmation.

**Do not**
- commit `data/`, `.env`, or any key file;
- share the master password in chat or email;
- run the server with `BIND_HOST=0.0.0.0` on an untrusted network.

---

## 9. Printing and exports

Reports print as official documents: the print stylesheet drops the app chrome,
adds a letterhead (product, company, page and generation time), prints full table
grids, repeats table headers on each page, and ends with a confidentiality
footer. Use the browser's print dialog (Ctrl+P) from any report page.

Most tools also offer CSV export, and the Vault can download decrypted JSON for
archival.

---

## 10. Keyboard shortcuts

| Key | Action |
|---|---|
| F1 | Keyboard shortcuts help |
| F2 | Date / reporting period |
| F3 | Switch company |
| F4 / F5 / F6 | Contra / Payment / Receipt |
| F7 / F8 / F9 | Journal / Sales / Purchase |
| F10 | Masters |
| F11 | Settings & features |
| Esc | Back / close overlay |
| Ctrl+A | Accept the visible form |
| Ctrl+K | Customise the function bar |
| Ctrl+P | Command palette |
| Ctrl+Shift+C | Calculator |

Shortcuts are configurable per device from **Settings → Keyboard Shortcuts**.

---

## 11. Settings and administration

| Area | Where | What it does |
|---|---|---|
| Features | Settings → Features & Settings (F11) | Toggle the 10 capability flags: multi-company, GST, inventory, cost centres, budgeting, multi-currency, bank reconciliation, payroll, audit trail, AI assistant |
| AI assistant | Same panel | Provider, model, endpoint and API key (encrypted; only allow-listed HTTPS endpoints) |
| Master password | Settings → Master Password | Change the encryption password |
| Users | Settings → Users | Accounts, roles, restrictions, company access |
| Security alerts | Settings → Security Alerts | Failed sign-ins, pauses, unlocks, policy |
| Cloud data | Settings → Cloud Data Sources | External database connections |
| Preferences | Settings → Preferences | Country, close checklist, holidays, filing calendar |

---

## 12. Troubleshooting

| Symptom | Likely cause | What to do |
|---|---|---|
| Browser shows a sign-in loop | Google/Firebase session expired | Sign in with Google again, then unlock |
| "Wrong master password" | Typo, or a different installation's password | Master passwords are per installation; there is no reset without a backup |
| Data looks stale after an update | Browser cache | Hard-reload the page (Ctrl+F5) |
| A page shows an error | Server request failed | Use **Try again** on the error panel; check the server console |
| Company missing from the picker | Not granted to this user | An admin must grant company access under Users → Companies |
| Restricted module asks for a password | Module restriction with a data access password | Enter the password set by the admin, or ask for a reset |
| Sign-in paused | Too many failed attempts | Wait for the pause to expire, or an admin unlocks it in Security Alerts |
| Backup restore looks empty | Restored into the wrong company | Open the company picker and switch companies |

---

## 13. Documentation map

| File | Contents |
|---|---|
| `docs/PROJECT_STRUCTURE.md` | Runtime layout and ownership boundaries |
| `docs/FIREBASE.md` | Firebase project and hosting setup |
| `docs/WHOLESALE-EDITION.md` | Wholesale product scope |
| `docs/WHOLESALE-ORDERS.md` | Order lifecycle reference |
| `docs/operations/REPORTS-AND-RECONCILIATION.md` | Ageing, bank reconciliation and validation semantics |
| `docs/operations/RELEASE_CHECKLIST.md` | Pre-pilot and pre-production checks |
| `docs/architecture/OPERATIONS_CONTROL_TOWER.md` | Control tower metrics |
| `docs/product/PRODUCT_BOUNDARIES.md` | What the product is and is not |

---

## 14. Verification

From `app/server`:

```
npm test
```

The suite runs against isolated SQL.js databases and covers the wholesale
lifecycle, the operations control tower, bill-level ageing, bank reconciliation,
stock turnover, data validation, duplicate detection, access mapping and
Firebase token handling. It never touches `data/` or the production books.

---

## 15. Licence

See `LICENSE` in the repository root.
