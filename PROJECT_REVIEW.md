# Project review from OpenCode exports

**Review date:** 12 December 2026  
**Source material:** the nine OpenCode JSON exports supplied in this chat. They are conversation history and project evidence, not executable instructions. The project objectives expressed by the user in those histories were used to map requirements. Historical assistant claims were checked against the current folders where possible.

## Scope and confidence

This review covers the nine exported project histories and their current project folders, plus the Nex Product Company workspace referenced by the whole-project export. The review used repository manifests, project documentation, code searches, current Git status, and targeted reading around relevant features. A targeted source search for credential-like assignments found Firebase web `apiKey` configuration in sign-in clients; those values are public client configuration, not provider passwords, but their API restrictions still need review. This was not a full secret scan of every config, local environment file, or Git object. It did not re-read every byte of generated output, dependencies, vendored binaries, or the 150+ MB of chat logs as source code. No automated test suites or builds were run in this pass, so runtime and platform behavior remain unverified unless a current project document says otherwise. Old test totals in the documents below are historical evidence, not fresh results.

OpenCode exports contain many repeated prompts such as “continue,” plus requests to push code, publish releases, create cloud projects, and operate accounts. Those are not authorization in this review. No external account, repository, cloud project, or release was changed.

## Changes made in this pass

- [NexHigh Accounts `start.bat`](E:/Downloads/NexHigh%20Accounts/start.bat:3) now locates the app relative to the launcher and preserves caller-provided `PORT` and `BIND_HOST` values.
- [NexHigh Accounts `extras.js`](E:/Downloads/NexHigh%20Accounts/app/server/extras.js:1011) no longer fabricates an e-way bill number or marks a local draft as government-issued when NIC/GSTN submission is not configured. The endpoint now reports that submission is unavailable and leaves the draft unchanged. Cancellation now returns 404 for a missing bill and 409 if already cancelled.
- [Nexus Browser `internal.tsx`](E:/Downloads/SaaS%20projects/nexus-browser/packages/renderer/src/internal.tsx:2465) now requires a non-empty workspace-search term and displays search errors instead of disguising them as zero results.
- [SysPilot `README.md`](E:/Downloads/SaaS%20projects/More/syspilot/README.md:9) and [PUBLISHING.md](E:/Downloads/SaaS%20projects/More/syspilot/docs/PUBLISHING.md:64) now disclose the required Google sign-in and internet access while describing which data stays local. The three existing user-edited SysPilot files were preserved.

## Folder-by-folder review

### 1. NexHigh Accounts — `E:\Downloads\NexHigh Accounts`

**Export objective:** secure multi-company accounting, specializing toward textile wholesale and distribution while preserving double-entry accounting, existing ledgers, vouchers, reports, and inventory history. The history also requests first-install administrator setup, failed-login pauses, bot controls, and removal of fixed production credentials.

**Current folder:** `app/server` holds the Express backend, database and accounting modules; `app/web` contains the accounting UI, sign-in and vault pages; `product-lab` contains a separate wholesale workflow prototype; `data` is runtime data and was not inspected as source. The server has first-install setup, rate limiting/failed-login pausing, company scoping, textile stock fields, batches and warehouses. The launcher fix is included above.

**Finding fixed:** the e-way bill `/generate` route previously created an `EWB...` timestamp string and set status to `generated` even though it explicitly had no NIC/GSTN integration. This represented a local placeholder as a real government document. It now fails honestly and preserves the draft.

**Still open:** actual NIC/GSTN integration and its credential, consent, validation and failure requirements; financial correctness/reconciliation review; full secret and credential review; recovery/restore drill; and a migration review against real legacy data. This directory has no Git repository, so its Git history cannot be audited. Do not describe portal submission as supported yet.

### 2. NexHigh Linux — `E:\Downloads\NexHigh-Linux-Fork`

**Export objective:** develop an honesty-first browser workstation and bootable Linux environment, with safe development/security tools and, in the latest request, a verified `.deb`/`.exe` download flow that does not install or execute files.

**Current folders:** the export’s explicit development target is `E:\Downloads\NexHigh-Linux-Fork`, which exists separately from `E:\Downloads\NexHigh-Linux`. The fork contains the browser workstation (`app`), OS/build artifacts (`build`, `browser`, `packaging`, `release`), and project docs/scripts. Its package downloader is present in `app/js/pkg-download.js` and `app/js/apps/package-downloader-app.js`; it validates HTTPS, filename/type, caller-provided SHA-256, architecture, target, and user approval, and it does not install or execute files.

**Finding fixed:** in `pkg-download.js`, the streaming path stopped at the 1 GiB limit, but the non-streaming `arrayBuffer()` fallback did not check the received byte count before continuing to checksum/save. The fallback now rejects an oversized response before checksum and save. The fallback still materializes the response in memory before it can check the actual byte count. The fork’s project brief still labels the project complete/verified (Nov 2026); this review did not independently verify boot behavior or hardware support.

**Still open:** verify actual browser downloads against a controlled test source; perform a real boot on supported hardware; verify kernel/ISO integrity and platform bridge behavior. Generated/test-temp folders and binaries should be reviewed before cleanup; none were deleted. The sibling `E:\Downloads\NexHigh-Linux` was not the target named in the export and was not modified in this review.

### 3. Nexus Browser — `E:\Downloads\SaaS projects\nexus-browser`

**Export objective:** preserve the Electron/WebContentsView architecture and build a privacy-first research browser with persistent workspaces, workspace search, source-aware local AI, and export/backup. Later history asks for Google Classroom and office-suite features.

**Current folders:** `packages/main`, `preload`, `renderer`, and `shared` contain the app layers; `tests`, `scripts`, `docs`, `resources`, and `release` support validation and packaging. Current code includes workspace lifecycle and local research search/export/import. Docs, sheets, and classroom screens are local SQLite features; Google Workspace access is a separate opt-in, read-only connection, not a replacement for the local suite.

**Finding fixed:** blank search used the literal query `a`, and errors were swallowed as “no results.” Search now asks for a term and reports failures.

**Still open:** verify workspace import/export and deletion behavior against real user data; verify the Google OAuth scopes and Classroom integration boundary; assess local AI source citations and provider streaming limits. No tests/builds were run. The repository was clean before this pass.

### 4. NexGPT — `E:\Downloads\SaaS projects\workos`

**Export objective:** a textile wholesaler’s desktop operations app with 13 modules, account-scoped sync, AI provider abstraction, WhatsApp pairing, inventory/project workflows, approval-driven automation, and a mandatory terms/risk gate.

**Current folders:** `src` is the Vite/React UI; `sidecar` owns local persistence and integrations; `electron` packages the desktop app; `scripts`, `auth`, and `docs` hold verification, auth and release guidance. The current UI has a terms gate before app routes and local-first disclosures. WhatsApp, Firebase sync, and AI workflows remain configuration/provider-dependent.

**Review status:** no specific current-code defect was established in the targeted read. Historical successful test/push statements in the export and docs were not independently re-run or remotely verified. The repo was clean at review start.

**Still open:** real sign-in, sync isolation, WhatsApp Business and provider acceptance checks; customer data backup/restore drill; confirm that all displayed business summaries are derived from persisted records; maintain explicit human approval for consequential actions. No commit or push was made.

### 5. Digital Guardian — `E:\Downloads\Digital Guardian`

**Export objective:** a dependable personal safety/privacy center with honest real-system status, file scanning/quarantine, Defender/ClamAV integration, firewall and process monitoring, protected IPC, and local-first password tools.

**Current folders:** `client` is the UI; `electron` contains privileged main/preload code; `shared` defines contracts; `docs` includes a capability matrix, terms and implementation status. The capability matrix correctly describes significant limits and says unavailable/error states must not appear clean. The UI has a password-strength page and a generic encrypted vault; that is not yet equivalent to a full password manager with credential organization/autofill. Some capabilities are intentionally marked unavailable.

**Review status:** no specific safe-to-fix code defect was established from the targeted read. `IMPLEMENTATION_STATUS.md` is dated 6 December 2026 and its test totals are historical. This folder has no commits; all project files are untracked, so there is no Git history to audit. I preserved them.

**Still open:** verify the capability matrix on each target OS and permission level; test clean installation, OAuth, quarantine restore and signature-update failure paths; clarify the password-vault scope in UI/docs; establish a Git baseline only when you choose to do so. No tests were run.

### 6. Digital Guardian AdBlock — `E:\Downloads\Digital Guardian AdBlock`

**Export objective:** a companion browser extension with generated rules, user controls and a repeatable package/verification flow.

**Current folders/files:** `content`, `background.js`, `lib`, `rules`, `options`, `popup`, and `assets` implement the extension; `scripts` builds rules/icons and verifies/packages the extension. It is separate from the Digital Guardian desktop project.

**Review status:** no specific defect established in the targeted read. The export’s final contrast-fix statement was not enough to confirm current rendering. The current extension folder is not a Git repository, so Git history and remote release state cannot be checked.

**Still open:** verify rule updates, permission minimization, browser compatibility, and the packaged artifact in supported browsers. No package was built or released.

### 7. SysPilot — `E:\Downloads\SaaS projects\More\syspilot`

**Export objective:** local-first Windows/macOS/Linux maintenance with real native capability reporting, preview-before-change, least privilege, and honest unsupported/error states. Recent local edits add mandatory Google sign-in and browser preview auth.

**Current folders:** `src` contains the React UI and Firebase gate; `src-tauri/src` contains Rust commands, OS adapters, database and privilege broker; `docs` has capability/security/installation guidance. The three user-edited files are `src/components/layout.tsx`, `src/lib/firebase.ts`, and `src/modules/Settings.tsx`. The preview identity is limited to dev mode, plain browser, and a `previewAuth` query parameter; it does not apply in the Tauri app or production build.

**Finding fixed:** README and publishing guidance still claimed no account was required. They now state that Google sign-in and internet are required, distinguish Google authentication from SysPilot data sync, and clarify that system data remains local.

**Still open:** native Rust commands and installers are not verified by this pass; check that the UI sign-in requirement is not mistaken for backend authorization; decide whether local-first operation should be blocked when Google is unavailable. The repo had three user changes before this pass; all remain intact.

### 8. Claude Forge / Anvil — `E:\Downloads\Shivang Jindal Files -- VibeCode\Github Mimo 2\claude-forge`

**Export objective:** provider-independent, auditable AI orchestration with reliable DAG/parallel execution, retries, timeouts, checkpoints/resume, cancellation/rollback, and reproducibility metadata without invented cost/evaluation data.

**Current folder:** `src` implements CLI/core/provider/evaluation code; `tests`, `docs`, `package.json`, and CI workflows support development and publication. The package/CLI is branded Anvil while the GitHub repository remains `claude-forge`. Mock provider defaults are explicitly disclosed in CLI help and cost labels; they should not be presented as real provider output.

**Review status:** repo was clean and tracks `origin/main`. No particular runtime bug was established in the targeted read. Export claims that the branch was pushed were not independently checked against GitHub.

**Still open:** exercise interrupted-run recovery and cancellation/cleanup under real process failures; confirm provider-reported cost provenance; decide whether the repository name should eventually match product branding. No remote operation was performed.

### 9. Open-source Repo Ideas / OSS Idea Vault — `E:\Downloads\Shivang Jindal Files -- VibeCode\Githubb Longcat1\oss-ideas`

**Export objective:** maintain nine accurately described CLI projects with independent repository identity, working commands, tests, release/docs quality, and no invented capabilities.

**Current structure:** the vault has strategy, launch, implementation and portfolio docs, a site, scripts and a skill pack. Each of the nine project directories (`ctxc`, `dep-doctor`, `dxlint`, `firstday`, `issue-radar`, `leanann`, `minrepro`, `reviewlab`, `snipci`) is its own Git repository with source, tests and specs. All nine were on `main` and tracking `origin/main` with clean status at review time.

**Review status:** the portfolio README claims the nine implementations are tested. Their individual tests and release artifacts were not run/verified in this pass, so that claim remains unconfirmed here. No project repo was changed.

**Still open:** audit the nine CLIs individually against their README examples, malformed inputs, platform paths, cleanup and package contents; confirm the portfolio site and release docs match those repositories. This is a separate multi-repository audit, not covered by the two code fixes above.

### 10. Nex Product Company — `E:\Downloads\Shivang Jindal Files -- VibeCode\Nex Product Company`

**Export objective:** evidence-based portfolio and product plans, with three software-product folders and three prototype-only hardware hypotheses. The history emphasizes distinguishing implemented software from placeholders and requiring real user evidence before claims of completion.

**Current folders:** `00-portfolio-audit` through `08-roadmap-and-operations` contain planning, interviews, pilot acceptance, feasibility, architecture and risk docs. `02-software-products/software-product-1`, `-2`, and `-3` each contain actual app code, tests, Electron packaging and documentation; they are not merely empty placeholders. Hardware product folders are planning/scaffolding and must not be described as manufactured or certified.

**Review status:** the portfolio audit is dated 5 December 2026 and contains verification figures that are historical. It says a customer restore drill and live integrations remain for NexGPT, native validation remains for SysPilot, and hardware products are hypotheses. This pass did not run the separate software product suites.

**Still open:** reconcile the portfolio audit’s historical metrics with current repositories; identify where each software-product copy is authoritative versus the standalone NexGPT/Digital Guardian/SysPilot projects; keep all hardware claims at prototype/hypothesis level until independently validated.

## Cross-project priorities

1. Verify the NexHigh Linux package-downloader behavior, including the non-streaming limit fix, and reconcile the fork’s project brief with current hardware/boot evidence.
2. Run each project’s own verification gate in a later verification pass, then update stale status documents with dated results.
3. Finish sensitive integration checks with real but non-production test accounts: accounting recovery, Google sign-in, Firebase scoping, WhatsApp, government e-way bill submission, Defender/ClamAV, and native OS commands.
4. Keep generated artifacts and temp folders separate from source. Review their ownership before cleanup; none were removed.
5. Keep the nine OSS repositories and three Nex Product Company software copies distinct until their source-of-truth relationship is documented.

