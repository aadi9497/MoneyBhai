# Database schema (proposal — deferred to v2.0, Supabase PostgreSQL)

Not yet implemented. The Phase 1 engine types (`src/lib/finance/types.ts`) map
one-to-one onto these tables, so the engine runs unchanged against cloud data.

## Principles

- Every row carries `user_id` and, where relevant, `profile_id`. **RLS** on every table: `user_id = auth.uid()`, plus a `profile_id` check through `profiles.user_id`.
- Money is stored as `bigint` minor units plus a `char(3)` currency. Never `float` or `numeric` money.
- Stable text IDs come from the engine: content-derived transaction IDs make sync idempotent with `insert … on conflict do nothing`.
- Optimistic concurrency uses a `version int` on mutable rows. Approval and settlement writes run in a single transaction (Postgres function).
- No document binaries are stored — only fingerprints and row/page references.
- Timestamps are `timestamptz`; months are `char(7)` (`YYYY-MM`).

## Tables

| Table | Key columns | Constraints / notes |
|---|---|---|
| `profiles` | id, user_id, name, country, base_currency, timezone, shared_housing, cash_policy, shared_suggestion_minor | unique (user_id, name) |
| `income_sources` | id, profile_id, name, kind, keywords text[] | |
| `accounts` | id, profile_id, alias, kind, currency, last4 char(4) null, requires_statements, archived | last4 ~ '^\d{4}$' |
| `categories` | id, profile_id, name, foundation, archived, parent_id null | unique (profile_id, lower(name)) |
| `column_mappings` | account_id PK, mapping jsonb, version | |
| `import_batches` | id, profile_id, account_id, file_alias, file_fingerprint, rows_read/imported/skipped, period_start/end, balance_check, imported_at | unique (account_id, file_fingerprint) |
| `source_transactions` | id (content-derived), profile_id, account_id, batch_id null, origin, file_fingerprint, row_ref, page_ref, extraction_method, extraction_uncertainty, txn_date, posting_date, date_uncertain, description, merchant, amount_minor, currency, reference, note | PK id; index (profile_id, txn_date); index (account_id, merchant, amount_minor) |
| `corrections` | txn_id PK, type, category_id, income_source_id, note, created_at | |
| `monthly_adjustments` | id, profile_id, month, merchant, correction jsonb | unique (profile_id, month, merchant) |
| `rules` / `rule_versions` | id, profile_id, name, conditions jsonb, action jsonb, priority, version, effective_from, active, reason | versions are append-only |
| `review_resolutions` | id, profile_id, kind, txn_id null, month null, account_id null, value jsonb, resolved_at | unique (profile_id, kind, coalesce(txn_id, month‖account_id)) |
| `review_issues` | (derived by the engine; materialised view for reporting only) | |
| `shared_expenses` | id, profile_id, txn_id null, date, description, category_id, currency, total_minor, paid_by, split_method, user_share_minor | check: user share + Σ participant shares = total |
| `shared_participants` | shared_expense_id, name, share_minor | PK (shared_expense_id, name) |
| `settlements` | id, shared_expense_id, participant, kind (collected/paid/waived), amount_minor, date, txn_id null, note | check amount_minor > 0 |
| `month_closures` | profile_id, month, state, reopened_at, reopen_reason | PK (profile_id, month) |
| `approval_versions` | profile_id, month, version, approved_at, totals jsonb, note | PK (profile_id, month, version) |
| `ledger_entries` | profile_id, month, version, txn_id, … contribution columns (expense_minor, income_minor, …), category_id, type, rule_id, reason | PK (profile_id, month, version, txn_id); insert-only |
| `recurring_bills` / `bill_instances` | bill: name, provider, account_id, frequency, typical_minor, due_day; instance: month, due_date, amount_minor, status, payment_txn_id, calendar_event_id | unique (bill_id, month) |
| `budgets` / `goals` | category budgets per month; goal target, date, contributions | Later phase |
| `report_snapshots` | profile_id, month, approval_version, kind, checksum, generated_at | No file bodies unless the user opts in |
| `integration_connections` | user_id, provider, scopes, encrypted_refresh_token bytea, status, connected_at | Token encrypted with a server key; never exposed to clients |
| `reminder_preferences` | profile_id, channel, local_time, enabled, report_day (1–28) | |
| `reminder_jobs` / `delivery_logs` | idempotency_key unique, kind, local_date, status, attempts, provider_message_id, error | unique (user_id, kind, local_date, channel) |
| `push_subscriptions` | user_id, endpoint, keys | Later phase |
| `audit_events` | id, user_id, profile_id, at, action, detail | Append-only |

## Approval transaction (Postgres function)

`approve_month(profile_id, month, expected_closure_version, entries jsonb, totals jsonb)`
locks the `month_closures` row, checks the version, inserts the next
`approval_versions` and `ledger_entries` rows, and sets the state to `approved`.
It fails if the month is already approved.
