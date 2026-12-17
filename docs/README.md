# NexHigh Accounts

A professional, encrypted, multi-user accounting application.

## Quick Start

**Option 1 — Double-click** `start.bat` in this folder.

**Option 2 — Manual:**
```
cd "E:\Downloads\NexHigh Accounts\app\server"
node server.js
```
Then open **http://localhost:4000** in your browser.

## Sign In

No passwords are stored in this repository or printed by `start.bat`.

1. **Master password** — unlocks/encrypts the local database. On a fresh install you
   choose your own master password; it is never reused for your admin account.
2. **First-install setup** — with no users yet, you create your own administrator
   (unique username + strong password). There is no known default `admin` account.
3. **Admin / user sign-in** — with a unique account. Passwords are scrypt-hashed
   with per-account random salt.

### Password reset / recovery
- A signed-in admin can issue a **one-time reset token** for any user
  (30-minute expiry, single use, all sessions revoked).
- Locked-out users can request recovery; an admin issues a token.
- Users can change their own password by providing the current one.
- **Master password**: not backed up and no plaintext backdoor exists. If lost,
  recover from an encrypted backup in **Trash / Backup**, or re-encrypt from a
  saved snapshot. Without it (and a backup), encrypted data cannot be recovered.

**Security rules of thumb**
- Master password ≠ admin password. Use a password manager.
- Enable Firebase App Check + Firestore rules. The Firebase `apiKey` in client
  code is **not** a secret; restrict it in Google Cloud Console.
- No service accounts, `.env`, or `*.key`/`*.pem` files in releases.

## Features

- Encrypted database (AES-256-GCM) — data at rest is never plaintext
- Multi-user sign-in with roles (admin / user)
- Company-level access control — restrict which companies each user can see
- 10 toggleable feature flags (GST, Inventory, Payroll, AI Assistant, etc.)
- Double-entry vouchers with balancing enforcement
- Reports: Trial Balance, P&L, Balance Sheet, Day Book, Ledger, Stock Summary
- Textile stock masters: SKU, barcode, HSN/GST, material, colour, design, style,
  selling unit and unit factor, with a batch-wise inventory view (godown,
  quantity, rate, manufacturing/expiry dates)
- Bill-level receivables/payables ageing with FIFO payment application and advances
- Bank reconciliation with signed statement summaries, ranked voucher candidates,
  and bank-ledger-aware auto-matching
- Read-only data validation: voucher balance, trial balance, cross-company
  references, duplicate voucher numbers/party codes and stock integrity
- AI assistant integration (configure API key in Settings)
- Operations Control Tower: fulfillment board, overdue commitments, stock-risk
  KPIs, receivables signal, and company-scoped order CSV export

## Folder Structure

```
NexHigh Accounts/
├── start.bat              <- double-click to launch
├── app/
│   ├── server/            <- backend (Node.js)
│   │   ├── server.js
│   │   ├── secure-db.js
│   │   └── node_modules/
│   └── web/               <- frontend (HTML/CSS/JS)
│       ├── app.html
│       ├── login.html
│       ├── signin.html
│       ├── css/
│       └── js/
├── data/                  <- encrypted database
│   ├── accounts.db.enc
│   └── accounts.db.enc.sha256
├── docs/                  <- architecture, product, operations, and runbooks
└── product-lab/           <- three separately scoped future product candidates
```

## Important

- Keep `data/accounts.db.enc` safe — it contains ALL your encrypted data.
- If you forget the master password, the data cannot be recovered (that's the point of encryption).
- The server binds to `127.0.0.1` only — it is not accessible from other machines.
