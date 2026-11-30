# MailroomTest MVP tasks

Each task block below is self-contained. The architecture, API and cost
assumptions are in [mvp-plan.md](mvp-plan.md). Every task follows the repo standards: TypeScript
ESM on Node 22, pnpm, oxlint, oxfmt, `tsc --noEmit` in strict mode, colocated vitest tests, exact
version pins, and no warnings.

## Prerequisites that need an owner

These block live tasks. Assign an owner to each before MT-1 starts.

| ID | Prerequisite | Needed by | Owner |
|---|---|---|---|
| P1 | Domain on Cloudflare DNS. Pick a subdomain for inbound mail (e.g. `in.<domain>`) that does not collide with existing MX records | MT-1, MT-10 | **TBD** |
| P2 | Cloudflare account with Workers, D1 and Email Routing. API token scoped to those | MT-1, MT-10 | **TBD** |
| P3 | Sender account at an external provider (Resend / Postmark / SES / SendGrid free tier) with SPF and DKIM verified on a sending domain | MT-1, MT-6, MT-10 | **TBD** |
| P4 | npm scope `@mailroomtest` (check it is available) and a publish token | MT-10 | **TBD** |
| P5 | CI secret store for `MAILROOMTEST_API_KEY` and the provider key | MT-10 | **TBD** |

## Dependency graph and parallel waves

```
Wave 0:  MT-0 Scaffold ─────────────┐        MT-1 Validate delivery (needs P1–P3)
                                    │                 │  (gates all hosted work)
Wave 1:  MT-6 Reset demo app ◀──────┤        ┌────────┴────────┐
                                    └──────▶ MT-2 Inbox API    MT-3 Capture email
Wave 2:                                      └────────┬────────┘
                                             MT-4 Retrieval API + @mailroomtest/client
                                             MT-5 Quotas & retention
Wave 3:                    MT-7 @mailroomtest/playwright   MT-8 @mailroomtest/cypress   MT-9 Other runners
Wave 4:                    MT-10 Deploy, end-to-end verification, DNS & diagnostics docs
```

| Task | Depends on | Can run in parallel with |
|---|---|---|
| MT-0 | — | MT-1 |
| MT-1 | P1, P2, P3 | MT-0, MT-6 |
| MT-2 | MT-0, MT-1 | MT-3, MT-6 |
| MT-3 | MT-0, MT-1 | MT-2, MT-6 |
| MT-4 | MT-2, MT-3 | MT-5, MT-6 |
| MT-5 | MT-2, MT-3 | MT-4, MT-6 |
| MT-6 | MT-0, P3 for the live send only | MT-1 – MT-5 |
| MT-7 | MT-4, MT-6 | MT-8, MT-9 |
| MT-8 | MT-4, MT-6 | MT-7, MT-9 |
| MT-9 | MT-4 | MT-7, MT-8 |
| MT-10 | MT-5, MT-7, MT-8, MT-9, P1–P5 | — |

Parallel tasks run in separate worktrees (`wt switch <branch>`). MT-0 fixes the D1 migration
numbers and the package boundaries so that parallel tasks do not edit the same files.

---

## MT-0 — Scaffold monorepo, guardrails and API contract

**Depends on:** none · **Parallel with:** MT-1

Set up the repo so that the later tasks can run in parallel without conflicts.

- pnpm workspace: `apps/worker`, `packages/client`, `packages/playwright`, `packages/cypress`,
  `examples/reset-demo`, `spikes/`.
- Root guardrails: strict `tsconfig` (all flags from the global standards), oxlint (typescript,
  import and unicorn plugins), oxfmt, vitest and `prek` hooks. Run `pnpm config set
  minimumReleaseAge 1440` and `ignore-scripts true`.
- `apps/worker`: wrangler config with D1 binding `DB`, empty `email`, `fetch` and `scheduled`
  handlers, and `@cloudflare/vitest-pool-workers` for tests.
- `migrations/0001_init.sql` with tables `projects`, `api_keys(key_hash)`, `inboxes`, `messages`
  and `delivery_events`, plus the indexes. Later tasks add migrations numbered `0002+` and
  claim their number in the PR title.
- `apps/worker/openapi.yaml`: the `/v1` contract from mvp-plan.md, including the error schema
  and its codes (`inbox_expired`, `not_found`, `quota_exceeded`, `daily_limit_reached`).
- CI workflow: lint, format check, type check and tests. Actions pinned to SHAs, checked with
  `zizmor` and `actionlint`.

**Acceptance criteria**
- `pnpm install && pnpm -r lint && pnpm -r typecheck && pnpm -r test` passes with zero warnings.
- `wrangler d1 migrations apply DB --local` applies cleanly.
- The OpenAPI file validates with `redocly lint`, or an equivalent pinned tool.

**Verification**
- Run the commands above and record their output in the PR.
- Add a deliberate lint error and confirm the pre-commit hook blocks it, then remove it.

---

## MT-1 — Validate real delivery (spike)

**Depends on:** P1, P2, P3 · **Parallel with:** MT-0, MT-6 · **Gates:** MT-2, MT-3 and every
hosted task

Prove that the proposed stack receives real mail within the free-tier limits before anything is
built on it. The code stays in `spikes/delivery/` and is not production code.

- Enable Email Routing on `in.<domain>` with a catch-all rule that sends to a spike Worker.
  Confirm that Email Routing supports a catch-all on that subdomain.
- The spike Worker logs envelope `to` and `from`, `rawSize`, the parse time from `postal-mime`
  (or the chosen parser), and the arrival timestamp. Records go to a spike D1 table.
- A sender script uses the P3 provider's API to send to a fresh `t-<random>` address. The
  messages are:
  - a plain-text reset email
  - a ~30 KB HTML reset email with a template look
  - a ~300 KB message with an inline image
  - a ~900 KB message
  - a message with no `Message-ID`
- Send 50 messages over 10 minutes, including bursts of 10 at once.

**Acceptance criteria**
- `spikes/delivery/RESULTS.md` records:
  - delivery latency (provider accept → `email()` invoked) as p50, p95 and max
  - parse CPU time as p50, p95 and max for each message size
  - any `EXCEEDED_CPU` errors
  - whether a subdomain catch-all works
  - whether `message.to` is always the envelope recipient
- **Go/no-go statement**, one of:
  - (a) parse at ingest on Free (parse p95 ≤ 7 ms on messages ≤ 300 KB)
  - (b) store raw on ingest and parse lazily on first read on Free
  - (c) move to Workers Paid
- The statement includes the evidence. MT-2 and MT-3 must use the chosen option.
- An expected-workload line using the MT-5 formula and the measured numbers.

**Verification**
- Attach Workers log excerpts (ids and timings only) and the D1 query used to compute the
  percentiles.
- Re-run the 30 KB case 20 times and confirm p95 is stable within ±20%.

---

## MT-2 — Temporary inbox API

**Depends on:** MT-0, MT-1 · **Parallel with:** MT-3, MT-6

- `POST /v1/inboxes`, `DELETE /v1/inboxes/:id` and `GET /v1/inboxes/:id`, as in the OpenAPI
  contract.
- Addresses are `t-` plus 26 base32 characters from `crypto.getRandomValues` (128 bits). A
  unique index on `address` means a collision makes the insert fail and retry once.
- TTL: default 15 min, minimum 1 min, maximum 24 h. The optional `label` is up to 200 chars and
  is stored for diagnostics only.
- Auth: `Authorization: Bearer mrt_<keyId>_<secret>`. Look up the hash by `keyId` and compare in
  constant time. A missing or invalid key returns 401 with no hint about whether the key exists.
- Every query is scoped by `project_id`. Another project's inbox returns 404. An expired inbox
  returns 410 with `expiredAt` until it is purged.
- Key management for the MVP is a script, `pnpm --filter worker keys create --project <slug>`.
  It prints the key once. There is no dashboard.

**Acceptance criteria**
- 100 concurrent `POST /v1/inboxes` calls return 100 distinct addresses and ids.
- Project B gets 404 when it calls any route with project A's inbox id. A key that has been
  deleted from D1 gets 401.
- An expired inbox returns 410 on every route. No write route can extend an expired inbox.

**Verification**
- Worker tests (`vitest-pool-workers`, local D1) for each acceptance criterion and for the error
  paths: malformed key, missing header, TTL out of range, unknown id.
- Mutation check: remove the `project_id` predicate and confirm the cross-project test fails.

---

## MT-3 — Capture incoming email

**Depends on:** MT-0, MT-1 · **Parallel with:** MT-2, MT-6

The `email()` handler routes by `message.to`, which is the envelope RCPT TO and not the `To:`
header. It then parses the message using the method chosen in MT-1 and stores it.

Stored fields: envelope from/to, header From/To/Cc/Reply-To, Subject, Date, Message-ID, text,
html, `links[]` (href and text, from HTML anchors and from URLs in the text part, entity-decoded
and de-duplicated), Authentication-Results, size and `receivedAt`.

Defined behavior:

| Case | Behavior | Delivery event |
|---|---|---|
| Local part doesn't match `t-[a-z2-7]{26}` | `setReject("550 5.1.1 unknown mailbox")` without a D1 read | none, because no inbox is known |
| Well-formed but unknown address | 550 reject | none |
| Address of an expired inbox (not yet purged) | 550 reject | `rejected_expired` on that inbox |
| `rawSize` > 1 MiB | `setReject("552 5.3.4 message too large")` before reading the stream | `rejected_oversized` with the size |
| Malformed MIME, or the parser throws | Accept and store with `parse_error`, keeping headers and raw MIME truncated to 256 KiB | `parse_failed` |
| Duplicate (same inbox + Message-ID, or SHA-256 of the raw message if there is no Message-ID) | Accept and store once, with an idempotent insert | `duplicate_ignored` |
| Inbox message quota reached (MT-5) | 552 reject | `rejected_quota` |
| Transient D1 error | Let the exception propagate so the sender retries; never `setReject` | none |

Logs contain only the inbox id, message id, size, parse time and outcome code. They never
contain the subject, body, links or full address.

**Acceptance criteria**
- Every row of the table has a test that uses a fixture `.eml` and a fake `ForwardableEmailMessage`.
- A message sent to two MailroomTest inboxes, as two envelope recipients, is stored once in each
  and in no other inbox.
- Links in quoted-printable HTML come out as decoded hrefs, for example `&amp;` becomes `&` and
  soft line breaks are joined.

**Verification**
- Fixture tests in `apps/worker/test/fixtures/*.eml`, including real-world-style samples from
  common providers (generated, with no real data).
- Property test (`fast-check`): random byte input never throws out of the handler. It either
  stores the message with `parse_error` or rejects it.
- Check logs by asserting that the captured `console.*` output in tests contains no subject or
  link from the fixtures.

---

## MT-4 — Retrieval API and shared client `@mailroomtest/client`

**Depends on:** MT-2, MT-3 · **Parallel with:** MT-5, MT-6

**Package:** `@mailroomtest/client` (`packages/client`). It is framework-independent, Node 22,
ESM only, and has zero runtime dependencies (it uses global `fetch`).

Server:
- `GET /v1/inboxes/:id/messages?since=&wait=` long-polls. `wait` is at most 25 s; the server
  checks every 1 s, staying within the 50-queries-per-invocation limit, and returns as soon as
  messages exist after `since`.
- `GET /v1/inboxes/:id/messages/:msgId` returns the full message.
- `GET /v1/inboxes/:id/events` returns delivery events.

Client:
- Methods:
  - `new MailroomTest({ apiKey, baseUrl? })` falls back to `MAILROOMTEST_API_KEY` and
    `MAILROOMTEST_BASE_URL`, and fails fast with a clear message if neither is set
  - `createInbox`, which returns an `Inbox`
  - `inbox.waitForEmail(matcher, { timeout })`, with matcher fields `from`, `subject`, `text`
    (string or RegExp) and `predicate`
  - `inbox.messages()`
  - `inbox.delete()`
  - `email.link(pattern)`, which throws and lists the available link hosts and paths (not query
    strings) when nothing matches
  - `email.links`
- Authentication, retry with jitter on 5xx and network errors, `429 Retry-After` handling and
  long-polling all live in the client and nowhere else.
- `MailroomTestTimeoutError` contains:
  - the address, inbox id and label
  - the inbox expiry state
  - time elapsed and the number of polls
  - each non-matching message (from, subject, receivedAt) and which matcher field failed
  - delivery events
  - a next-steps checklist (did the app send to this exact address? check provider
    logs/suppression list, check the DNS MX for `in.<domain>`, check the `/events` output)
- It never contains bodies, links or the API key. The `toString()` output is safe to print in
  CI logs.

**Acceptance criteria**
- Two `waitForEmail` calls on different inboxes in the same process each resolve only to their
  own message.
- With no email sent, `waitForEmail({ timeout: 3000 })` rejects within 3 s + 1 poll interval.
  The error contains the fields listed above. A snapshot test covers its format.
- When a matching message arrives during the wait, the call resolves in under 1.5 s after the
  message is stored.

**Verification**
- Client unit tests against an in-process fake implementing the OpenAPI contract. Inject a fake
  clock and do not use real sleeps.
- Integration tests against `wrangler dev` with local D1. Messages are injected through the
  `email()` test helper.
- Concurrency test: 20 inboxes, 20 concurrent waits, and messages injected in shuffled order.
  Each wait gets exactly its own message.
- Redaction test: a fixture with a token link. Assert that the token does not appear in the
  timeout error, `toString()` or any logged output.
- `publint` and `@arethetypeswrong/cli` pass on the packed tarball.

---

## MT-5 — Quotas and retention

**Depends on:** MT-2, MT-3 · **Parallel with:** MT-4, MT-6

- Per-project limits, stored on `projects` with these defaults:
  - 50 active inboxes
  - 2,000 inbox creations per UTC day
  - 20 messages per inbox
  - 1 MiB message size
  - 24 h maximum TTL
- Limits are counted with indexed `COUNT` reads (5M/day free), not counter rows, which would
  cost writes. Over a limit, the API returns 429 with `Retry-After` and names the limit.
- Expired inboxes are inaccessible immediately, because every read filters on `expires_at`. A
  Cron Trigger runs every 5 min and deletes expired inboxes, their messages and their events in
  batches small enough to stay within 10 ms of CPU.
- When a D1 daily limit is hit, the API returns 503 `daily_limit_reached` with the next 00:00
  UTC reset time.
- `docs/capacity.md` gives the capacity formula. Inputs: tests/day, peak CI concurrency, wait
  time per test, long-poll vs polling interval, average message size and retention. Outputs:
  Worker requests/day, D1 rows written/read per day and peak storage, each compared with the
  free limits. It includes a worked example that uses the MT-1 measurements.

**Acceptance criteria**
- Creating the 51st active inbox returns 429. Deleting one lets the next creation succeed.
- An inbox past `expires_at` returns 410 before the purge and 404 after it. After the purge, its
  messages and events have zero rows.
- The capacity doc states the binding free-tier limit and the maximum tests per day for the
  documented assumptions.

**Verification**
- Worker tests with a controllable clock for expiry and purge, including a purge of 5,000
  expired rows in several runs.
- Run the purge query with `EXPLAIN QUERY PLAN` and confirm it uses the `expires_at` index.
- Formula check: a vitest test evaluates the capacity formula on the worked example, so
  the doc and the code agree.

---

## MT-6 — Password-reset demo app

**Depends on:** MT-0 (P3 for the live send only) · **Parallel with:** MT-1 – MT-5

`examples/reset-demo` is a minimal Node app (Hono or plain `node:http`) with these routes:
`/forgot-password`, `POST /forgot-password`, `/reset-password?token=` and a "Password updated"
page. It sends through a real provider chosen by env var (`RESEND_API_KEY`,
`POSTMARK_SERVER_TOKEN` or SMTP URL). Tokens are single-use and expire after 15 min. The app is
shared by MT-7, MT-8 and MT-9.

**Acceptance criteria**
- `pnpm --filter reset-demo start` serves the flow. With no provider configured, it fails fast
  and names the env vars it needs.
- A used or expired token shows an error page.

**Verification**
- Unit tests that use an in-memory transport. Do not mock the HTTP layer.
- With P3 configured, one manual live send to a personal address, recorded in the PR.

---

## MT-7 — Playwright integration `@mailroomtest/playwright`

**Depends on:** MT-4, MT-6 · **Parallel with:** MT-8, MT-9

**Package:** `@mailroomtest/playwright` (`packages/playwright`). Peer dependency
`@playwright/test` (pin the current stable release when implementing). Depends on
`@mailroomtest/client`.

- It exports `test` and `expect`, extended with:
  - a worker-scoped `mailroomtest` option fixture (`{ apiKey?, baseUrl?, ttlSeconds? }`, falling
    back to env vars)
  - a test-scoped `inbox` fixture
- `inbox` is created fresh for **each test attempt**, so a retry gets a new address. Its label
  is `titlePath › w<workerIndex> › r<retry>`. It is deleted in teardown.
- On failure, it attaches `mailroomtest-diagnostics.json` to the test. The file holds the timeout
  error data and delivery events, with no bodies or links.
- `examples/playwright/password-reset.spec.ts` is the reset example. It runs against
  `reset-demo` through `webServer`.

**Acceptance criteria**
- `--workers=4 --repeat-each=5` runs 20 attempts. All addresses are distinct (checked in global
  teardown from per-test records), and each test receives only the email that carries its own
  nonce.
- When an attempt fails on purpose and is retried (`retries: 1`), the retry uses a different
  inbox, and the first attempt's late email does not satisfy the retry.
- A test that never triggers a send fails with the `MailroomTestTimeoutError` text in the report
  and the diagnostics attachment present.

**Verification**
- Run the commands above against `wrangler dev`, with mail injected through a dev-only, token-
  gated `POST /__dev/deliver` route that is compiled out of production builds. Do a live run
  with a real provider in MT-10.
- Check type tests (`tsd` or `expectTypeOf`) for the fixture types.

---

## MT-8 — Cypress integration `@mailroomtest/cypress`

**Depends on:** MT-4, MT-6 · **Parallel with:** MT-7, MT-9

**Package:** `@mailroomtest/cypress` (`packages/cypress`). Peer dependency `cypress` (pin the
current stable release when implementing). Subpath exports:
- `@mailroomtest/cypress/plugin` provides `setupMailroomTest(on, config)` for
  `setupNodeEvents`. It registers the `mailroomtest:createInbox`, `mailroomtest:waitForEmail`
  and `mailroomtest:deleteInbox` tasks.
- `@mailroomtest/cypress/support` provides `cy.createInbox()`, `cy.waitForEmail(inbox, matcher,
  opts)` and `cy.deleteInbox()`. These are custom commands typed through `Cypress.Chainable`
  augmentation.

Rules:
- The API key is read only in the Node process, from `process.env.MAILROOMTEST_API_KEY`. It must
  never go through `Cypress.env` or `config.env`, which reach the browser.
- RegExp matchers are serialized as `{ source, flags }` across `cy.task` and rebuilt in Node.
- `waitForEmail` sets the `cy.task` timeout to the wait timeout + 10 s, so the task never times
  out before the client. The error raised in the browser carries the full diagnostic text.
- Inboxes are created inside the test or `beforeEach`, so each retry gets a new inbox.
- `examples/cypress/password-reset.cy.ts` is the reset example against `reset-demo`.

**Acceptance criteria**
- `Cypress.env()` and the bundled spec contain no API key. A test asserts this in the browser,
  and a grep of the built bundle confirms it.
- Two Cypress processes run at the same time on different specs. Each receives only its own
  emails, and all addresses are distinct.
- A spec that never sends fails with the `MailroomTestTimeoutError` text visible in the Cypress
  command log.
- Type tests: `cy.waitForEmail` returns `Chainable<ReceivedEmail>`. Misuse, such as passing a
  function matcher, is a type error, because functions cannot be serialized.

**Verification**
- `cypress run` headless against `wrangler dev` with the dev delivery route, run twice at the
  same time for the concurrency check.
- Run with `retries: 1` and a forced first-attempt failure, and confirm the retry used a new
  address.

---

## MT-9 — Other runners: docs and adapter plan

**Depends on:** MT-4 · **Parallel with:** MT-7, MT-8

- `docs/runners.md`:
  - **Vitest:** a `test.extend({ inbox })` snippet for per-test isolation.
  - **Jest:** `beforeEach` and `afterEach` with a `useInbox()` helper. Notes on
    `testTimeout` vs `waitForEmail` timeout.
  - **WebdriverIO, node:test and others:** use the client directly in the Node context.
- Each snippet is a runnable example under `examples/<runner>/`, executed in CI against
  `wrangler dev`.
- Adapter decision record: for each runner, would a package remove real setup work or improve
  isolation? The current recommendation is no adapters for the MVP. Vitest's `test.extend` is
  about 10 lines, and Jest has no fixture model that an adapter would improve. The record lists
  what would change this, such as repeated user requests or worker-scoped key setup pain.

**Acceptance criteria**
- The Vitest example runs with `--pool=threads` and 4 workers, and the Jest example runs with
  `--maxWorkers=4`. In both, every test gets a distinct inbox and only its own email.

**Verification**
- CI job runs `examples/vitest` and `examples/jest`.
- A docs snippet check confirms each code block in `runners.md` matches its example file, so the
  docs cannot drift from the examples.

---

## MT-10 — Deploy, verify the full flow, document DNS and diagnostics

**Depends on:** MT-5, MT-7, MT-8, MT-9, P1–P5

- Deploy the Worker and D1 using `wrangler deploy` from CI, with an environment-protected job.
  Configure the Email Routing catch-all on `in.<domain>`. Create the first project key with the
  key script.
- Live run of `examples/playwright/password-reset.spec.ts`. The flow is: create a public
  address, `reset-demo` sends through the P3 provider, the test asserts the subject, follows
  the reset link and logs in with the new password. Also run the Cypress example live.
- `docs/setup-dns.md`:
  - Email Routing on a subdomain
  - the MX and TXT records Cloudflare generates
  - checking that the apex MX is unchanged
  - checking with `dig MX in.<domain>`
- `docs/diagnosing-delivery.md`, a decision tree keyed by the `MailroomTestTimeoutError` fields:
  - no events and no messages: the app didn't send, or the provider suppressed or deferred it,
    or DNS is wrong
  - `rejected_*` events
  - messages arrived but did not match
  - inbox expired
  - `daily_limit_reached`
- Publish `@mailroomtest/client`, `@mailroomtest/playwright` and `@mailroomtest/cypress` at `0.1.0`
  with npm provenance, from a tagged CI release. This needs owner sign-off before the first
  publish.

**Acceptance criteria**
- The live Playwright reset test passes 10 consecutive runs with `--workers=4`. Record the
  delivery latency p95.
- A deliberately broken run (wrong address domain) produces a timeout error that someone
  unfamiliar with the code can diagnose using only `diagnosing-delivery.md`. Record that check
  in the PR.
- `npm view @mailroomtest/client` shows 0.1.0 with provenance. `npm i` into a scratch project and
  running the README example works.

**Verification**
- Attach CI run links, the latency numbers and the Cloudflare free-tier usage for the day of the
  test (Workers requests and D1 rows written) compared with the MT-5 estimate.
