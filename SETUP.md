# ApplyEase — Setup & Operations Guide

ApplyEase is an administrative workflow platform for a university records office:
dynamic application forms, multi-stage approval workflows with SLA escalation,
signature and official-seal management, document issuance, public verification,
and a full audit trail.

- **Stack:** React 19 + TypeScript + Vite + Tailwind CSS 4
- **Data:** Supabase (Postgres + Realtime), connected from configuration
- **Deployment:** Vite static frontend plus the existing Node/Vercel account API

The backend is deliberately invisible to end users. Students, faculty and
administrators never see a database setting, connection screen or provider name;
they sign in and work. Everything below is an operator task.

---

## 1. Quick start

```bash
npm install
npm run dev
```

Open <http://localhost:3000> and sign in.

Account credentials are **not documented in this repository**. The administrator issues
them when provisioning accounts; the operator keeps them in `CREDENTIALS.local.md`
(git-ignored) or a password manager. Sign-in is email + password only — the UI
never displays or pre-fills credentials, and there is no test-role switcher.

The administrator provisions new accounts from **Admin → Users**.

With the public Supabase values in `.env`, the app connects to Supabase under
RLS. Browser storage remains a workflow-data fallback, but sign-in requires a
Supabase Auth account; there is no local-password or demo-account bypass.

---

## 2. Configure Supabase (operator only)

### Step 1 — Create the schema

1. Open the existing Supabase project.
2. Open **SQL Editor → New query**.
3. Paste the complete contents of [`supabase/schema.sql`](supabase/schema.sql) and run it.
4. If the editor reports an error, resolve it before proceeding; do not run the app against a partial schema.

The script is re-runnable. It creates the ApplyEase tables, indexes, foreign keys,
helper functions, row-level policies, and Realtime publication membership. It
preserves profile/application rows. **Migration note:** if an older ApplyEase
`profiles` table has a `password` column, this script drops that column and its
values. Those plaintext passwords cannot be migrated; users must reset their
passwords through Supabase Auth. Before running against an existing populated
database, confirm this is acceptable and take a database backup using
**Database → Backups**. Do not export or retain plaintext passwords.

Tables created: `profiles`, `application_type_registry` (internal ID registry),
`application_types`, `applications`, `signature_assets`, `stamp_assets`,
`audit_logs`, and `notifications`.

### Step 2 — Configure environment variables

The current local `.env` naming is supported:

```
NEXT_PUBLIC_SUPABASE_URL="https://YOUR_PROJECT_REF.supabase.co"
NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY="sb_publishable_your_key"
SUPABASE_SERVICE_ROLE_KEY="server-only-key"
```

`VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` are also accepted.
Vite explicitly maps only the Supabase URL and publishable key into the browser
build. `SUPABASE_SERVICE_ROLE_KEY` is read only by the server-side account API;
never rename it with a `VITE_` or `NEXT_PUBLIC_` prefix, commit it, or put it in
client code. The repository ignores `.env`.

The URL and publishable key enable browser sign-in and data access under RLS.
The existing Node/Vercel server relays Supabase Auth and PostgREST calls through
a same-origin endpoint to avoid browser cross-origin transport failures. It
pins requests to the configured project, limits Auth to token/current-user/
logout endpoints, forwards the caller's Auth JWT, and uses the configured
publishable/anon key. Database queries continue to be enforced by the existing
RLS policies. The relay does not use a service-role key. The server-only key is
additionally required for **Admin → Users** account
creation, updates, password resets, and removal. In development, the Express
server reads `.env`. On Vercel, add the server-only key as a protected Function
environment variable and add the public values as build environment variables.
A static-only host must also provide the existing `/api/supabase-auth` relay
and protected `POST /api/users` server functions.

To obtain the server key, open **Project Settings → API Keys** in Supabase and
use a server-only **Secret key** (or the legacy `service_role` key). Put its
value only in the local `.env` as `SUPABASE_SERVICE_ROLE_KEY=...` or in the
hosting provider's server/function environment settings. Do not send it in
chat, commit it, or add it to any `VITE_`/`NEXT_PUBLIC_` variable. The local
`.env` currently does not have this variable configured.

Configure Supabase Auth:

1. In **Authentication → Sign In / Providers → Email**, make sure the Email
   provider is enabled.
2. In **Authentication → Settings → User Signups**, turn off **Allow new users
   to sign up**. This prevents anonymous/public registration; administrators
   can still create accounts through the dashboard or ApplyEase account API.
3. Keep email/password sign-in enabled. If your project requires email
   confirmation, configure SMTP and confirm the initial administrator account
   before signing in.

### Step 3 — Bootstrap the first administrator

1. In **Authentication → Users → Add user → Create new user**, enter the
   administrator's email and a unique password of at least 12 characters. Mark
   the email confirmed if the dashboard offers that option (or confirm it via
   the configured email flow).
2. In SQL Editor, link that Auth user to an ApplyEase profile (replace the
   placeholders with the actual administrator details):

```sql
do $$
declare
  v_auth_user_id uuid;
  v_email text;
begin
  select id, lower(email)
  into v_auth_user_id, v_email
  from auth.users
  where lower(email) = lower('admin@example.edu');

  if v_auth_user_id is null then
    raise exception 'Create the administrator in Supabase Auth before linking the profile.';
  end if;

  update public.profiles
  set auth_user_id = v_auth_user_id,
      role = 'admin',
      active = true,
      deleted_at = null
  where lower(email) = v_email;

  if not found then
    insert into public.profiles
      (id, auth_user_id, name, email, role, department, designation, phone, active)
    values
      (v_auth_user_id::text, v_auth_user_id, 'Administrator Name', v_email, 'admin',
       'Office of the University Registrar', 'University Registrar', '', true);
  end if;
end $$;
```

This keeps an existing profile ID (and its application references) when linking
an existing profile; otherwise it creates the initial profile.

Do not use the old demo `admin@gmail.com / 123` credentials. No demo passwords
or users are seeded. Use a unique password of at least 12 characters.

### Step 4 — Verify the schema and connection

```bash
npm run db:check
```

This makes read-only checks through the configured project and verifies all
eight required tables via a minimal schema-health RPC; it does not report row
counts or read personal records. It exits non-zero if configuration, schema, or
connectivity is missing. `npm run db:check` cannot install the schema; run the
SQL in Supabase SQL Editor first.

---

## 3. Runtime behaviour

| Behaviour | Detail |
|-----------|--------|
| Authentication | Email/password authentication uses Supabase Auth. ApplyEase roles and profile data are linked by `profiles.auth_user_id`; profile passwords are never stored in the application database or browser state. |
| Write-through | Authenticated application changes are persisted to Supabase. Account provisioning and profile changes use the server-only `/api/users` endpoint. |
| Realtime | Supabase Realtime updates are filtered by the same RLS rules as database reads. |
| First run | The first authenticated administrator login seeds the application-type catalog only. User accounts and demo credentials are not seeded. |
| Offline | Existing signed-in sessions retain local browser data and queue supported writes; fresh sign-in and account provisioning require Supabase connectivity. |
| Recovery | Pending supported writes are retried after connectivity returns. Account creation/password resets require an online server endpoint. |
| Reset | **Reset Demo Data** resets workflow/catalog data but preserves Auth accounts and profiles. |

Technical failures are logged to the browser console with an `[ApplyEase Cloud]`
or `[ApplyEase Auth]` prefix. Credentials are not logged.

---

## 4. Administrator tour

| Area | What it does |
|------|--------------|
| **Overview** | Executive KPIs, live department workload computed from workflow stages, audit activity stream. |
| **All Applications** | University-wide registry: search, status/department filters, deadline sorting, CSV export, open any file. |
| **Services & Workflows** | Create a service, then build its route: stages, owning department, assigned officer, SLA, and whether a stage carries a signature and seal. |
| **Form Builder** | Visual field designer with conditional logic, required documents, declarations and fee rules; draft → publish versioning. |
| **Documents** | A4 document designer with dynamic tokens and drag-positioned signature/seal slots. |
| **Signatures** | Issue, preview and revoke department signatures and seals. The administrator provisions them but cannot apply them. |
| **Users** | Provision student and staff accounts, deactivate, delete. |
| **Audit** | Immutable compliance trail with filters and per-application context. |

### Keyboard

| Shortcut | Action |
|----------|--------|
| `Ctrl/⌘ + K` | Command palette: search applications, students, pages and actions |
| `↑` / `↓` / `↵` | Move through palette results / open |
| `Esc` | Close palette, menu or dialog |

---

## 5. Roles, signing authority and records

The workflow has three levels of authority, enforced in the UI **and** in the store:

| Role | Can review live stages | Applies signature & seal | Sees closed student records |
|------|------------------------|--------------------------|-----------------------------|
| Student | no | no | own file only |
| Faculty / officer (e.g. Faculty Advisor) | yes — their department's queue | **no** | **no** |
| Head of department (or officer-in-charge) | yes | **yes — own department only** | **yes — students of that department** |
| Administrator | yes | **no** | **yes — every record** |

- Signature and seal are applied only by the **head of the department that owns the stage**, using **their own** signature asset and **their department's** seal. A HOD never signs with a colleague's signature.
- The administrator issues signature and seal assets in **Signatures**, but that authority is not usable for approving stages — a deliberate separation of duties.
- Titles that carry signing authority: `Head of Department`, `Chief Hostel Warden`, `University Registrar`, `Senior Accounts Officer` (deans and directors too). Set the title correctly when provisioning staff; other titles review and forward only.
- A stage marked “Requires HOD signature / seal” cannot be approved by anyone else. The review pane shows **Awaiting Head of Department signature** and names the department.
- When a file closes, access narrows to the Registrar (admin) and the head of the student's department. Faculty who handled earlier stages lose access and see a closed-record notice.

### Documents

Applicants attach PDFs and images with the application; they travel inside the application record, so every reviewer sees exactly what was submitted. Reviewers open an inline viewer (images render directly, PDFs in an embedded frame) or download the original before verifying or rejecting each document. Students can re-open their own uploads from the tracker.

Documents are stored as data URLs inside the application row. That keeps a single source of truth and needs no bucket setup, but it caps a file at a few MB and inflates the database. For large scans, move uploads to Supabase Storage and keep only the object path in the application.

### Official PDF and verification QR

Orders are drawn as a **vector PDF** with jsPDF — no browser screenshot — so they no longer fail on Tailwind v4 colours (`oklch`) and the text stays selectable and searchable. The renderer:

- places **one signature block per signatory actually applied** (one signer → one block, two → two), with the signature image, printed name, role and date;
- embeds every **department seal** that was applied;
- prints a **real QR code** linking to `/#verify=<code>`, which opens the public verification portal with the code pre-filled;
- compresses embedded images so a signed page stays around 300 KB instead of several megabytes.

The PDF is rendered once at issuance and stored with the record (`pdfVersion` tracks the renderer). If the layout changes, older records are re-rendered on demand instead of serving a stale file.

### Forms and requirements

In **Form Builder → New form** an administrator can create a completely new schema and attach it to a service **by name**; it becomes that service's draft until published. Every document requirement carries a **Mandatory / Optional** switch plus a maximum size, and every field has its own required flag. Optional documents never block submission; mandatory ones do.

### Deadline checks (SLA)

The **Run deadline check** button (admin dashboard and staff queue) executes the SLA scheduler immediately instead of waiting for the next background pass. For every open stage it compares the stage deadline against the clock and:

1. raises staged warnings at 50% / 75% / 90% of the SLA (warning 1–3),
2. marks the case overdue and escalates it to the administrator once the final threshold passes,
3. writes notifications and audit entries for each action.

Nothing is deleted or approved by this pass — it only measures time and records consequences.

---

## 6. Production build

```bash
npm run build     # emits dist/
npm run preview   # serve the production build locally
```

`npm run lint` runs the TypeScript check (`tsc --noEmit`).

Build `dist/` with the public Supabase URL and publishable key set in the host's
build environment. Changing them requires a rebuild/redeploy. Use the existing
Node server or a serverless host that also deploys `/api/users`; the frontend
alone is static, but secure account provisioning requires the protected server
endpoint and `SUPABASE_SERVICE_ROLE_KEY`.

---

## 7. Security notes

- Sign-in is handled by Supabase Auth. ApplyEase profile rows link to Auth user
  IDs; passwords are not stored in `profiles`, local storage, or cloud records.
- RLS is enabled on all application tables. Anonymous users cannot query those
  tables. Authenticated access is scoped by role, department, ownership, and
  assignment; admin account changes go through the authenticated server API.
- Public document verification uses a restricted RPC and returns only the
  fields needed to verify an issued record, not full application rows or uploads.
  The current verifier intentionally accepts a reference number, document
  number, or verification code and returns the applicant's name, registration
  number, department, signatory names/roles/dates, and signature images. Treat
  those identifiers and displayed verification data as public; review this
  disclosure with your institution before using real student records.
- The publishable key is intentionally public. Keep the service-role key only
  in server environment settings; it bypasses RLS and must never be embedded in
  Vite/client variables or shipped in `dist/`.
- The schema removes any legacy plaintext `profiles.password` column. Existing
  passwords are not imported into Supabase Auth; reset accounts through Auth.
- Use HTTPS for production and review the role/department rules for your
  institution before onboarding real records.

---

## 8. Troubleshooting

| Symptom | Cause / fix |
|---------|-------------|
| Supabase is not configured | Set `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` (or the supported `VITE_` equivalents), then restart/rebuild. Do not include secret keys in either public variable. |
| Data stops syncing, “Working offline” toast | Check project status, URL, network, and `npm run db:check`; local workflow data remains available, but Auth needs connectivity. |
| `npm run db:check` reports missing tables or RPC | Run the complete `supabase/schema.sql` in the SQL Editor for the project referenced by `.env`, then retry. |
| Console shows `PGRST205` / schema-cache errors | The schema is not applied to the project selected by the configured URL, or PostgREST needs a moment to refresh. |
| Login says account is inactive or unlinked | Create the user in Supabase Auth and link an active profile as described in Step 3; confirm the email matches. |
| Admin → Users reports server configuration error | Configure `SUPABASE_SERVICE_ROLE_KEY` only in the Node/Vercel server environment, then restart/redeploy. Do not add a public prefix. |
| Admin → Users returns 404 on a static host | Deploy the existing `/api/users` handler to a Node/serverless host or provide an equivalent protected endpoint. Static files alone cannot provision Auth accounts. |
| “Awaiting Head of Department signature” on a stage you own | The stage carries a signature/seal and only the department head may approve it. Check the officer's designation and department. |
| A HOD sees no signature in the signing dialog | No active signature is registered for them. Issue one in **Signatures** with the owner's exact name, role and department. |
| Faculty cannot see a completed application | By design: closed records are limited to the Registrar and the student's department head. |
| Port 3000 busy | `npm run dev -- --port 3001` |
