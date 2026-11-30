# MailroomTest MVP plan

MailroomTest gives a test a temporary, publicly routable email address. The test makes the app send
through its real email provider, then asserts on the message that arrives. Main example: password
reset.

Status: plan only. The tasks are in [mvp-tasks.md](mvp-tasks.md).
Implementation, deployment and live email tests run in later task runs.

## Architecture recommendation

```
 App under test ──(its own provider: SES / Postmark / Resend / SendGrid …)──▶ SMTP
                                                                              │
                                     MX for in.<domain> → Cloudflare Email Routing
                                                                              │ catch-all rule
                                                                              ▼
 ┌──────────────────────────── one Cloudflare Worker ───────────────────────────────┐
 │ email() handler   route by envelope RCPT TO → check inbox → parse → store        │
 │ fetch() handler   /v1 HTTP API: inboxes, messages (long-poll), events            │
 │ scheduled()       purge expired inboxes + messages (Cron Trigger)                │
 └───────────────────────────────────────┬──────────────────────────────────────────┘
                                         ▼
                                  D1 (SQLite): projects, api_keys, inboxes,
                                               messages, delivery_events
                                         ▲
 Test runner ── @mailroomtest/client ────┘  (HTTPS, Bearer project API key)
   ├─ @mailroomtest/playwright  (per-test `inbox` fixture)
   └─ @mailroomtest/cypress     (cy.task helpers; key stays in Node)
```

Decisions:

- **Use one Worker for email, HTTP and cron.** It deploys as one unit with one D1 binding and no
  queue. The Workers free plan allows 100 Workers, so splitting them later costs nothing.
- **Use a dedicated subdomain** (`in.<domain>`) with a catch-all rule that sends to the Worker.
  The apex domain's existing mail is not affected. Each delivery is its own `email()` call, one
  per envelope recipient (`message.to` is RCPT TO). That gives per-recipient routing for free.
- **Make addresses unguessable.** The format is `t-<26 base32 chars>@in.<domain>`, which is 128
  random bits. The handler checks the format before it touches D1, so random spam to the
  catch-all is rejected without a database read.
- **Store parsed fields, not raw MIME.** The stored fields are from, to, subject, text, html,
  extracted links, selected headers and Authentication-Results. Raw MIME is kept, truncated to
  256 KiB, only when parsing fails, so the failure can be diagnosed. The message size cap is
  1 MiB because a D1 row is capped at 2 MB. Larger messages are rejected at SMTP time.
- **Wait with long-polling, not client-side polling.** `GET …/messages?wait=20` holds the
  request open and checks D1 about every second. The free plan allows 50 D1 queries per
  invocation. Waiting uses no CPU time. This cuts Worker requests per test by about 5–10×,
  because request count is the free-tier limit that polling would hit first.
- **Scope everything to a project.** Every lookup is `WHERE id = ? AND project_id = ?`. Another
  project's inbox returns **404**, not 403, so the API does not reveal that it exists. API keys
  look like `mrt_<keyId>_<secret>` and only their SHA-256 hash is stored.
- **Keep logs content-free.** Routine logs carry only ids, sizes, timings and outcome codes.
  They never contain subjects, bodies, links or full addresses.
- **Record delivery events.** Each inbox records rejected or failed deliveries, such as
  oversized, arrived after expiry or parse failure. A timeout can then say *what happened*
  instead of just "nothing arrived".
- **Main risk: Email Worker CPU.** The free plan allows 10 ms of CPU per invocation, and the
  email handler counts against that. MIME parsing is the only CPU-heavy step. Task MT-1 measures
  it. Fallbacks, in order: parse lazily on first read instead of at ingest, then move to Workers
  Paid ($5/month).

## API sketch

```http
POST   /v1/inboxes                          {"ttlSeconds":900,"label":"reset › w2 › retry0"}
  201  {"id":"ibx_…","address":"t-k3…@in.example.com","expiresAt":"…"}
GET    /v1/inboxes/:id/messages?since=<cursor>&wait=20
  200  {"messages":[{"id":"msg_…","from":"…","subject":"…","receivedAt":"…"}],"cursor":"…"}
GET    /v1/inboxes/:id/messages/:msgId
  200  {"from","to","subject","text","html","links":[{"href","text"}],"headers","auth"}
GET    /v1/inboxes/:id/events               rejected/failed deliveries for diagnostics
DELETE /v1/inboxes/:id                      204; messages deleted immediately
  410  inbox expired (until purge) · 404 unknown or other project · 429 quota (Retry-After)
```

## SDK sketch

```ts
import { MailroomTest } from "@mailroomtest/client";

const ma = new MailroomTest({ apiKey: process.env.MAILROOMTEST_API_KEY });
const inbox = await ma.createInbox({ ttlSeconds: 900, label: "password-reset" });

await requestPasswordReset(inbox.address); // app sends via its real provider

const email = await inbox.waitForEmail({ subject: /reset your password/i, timeout: 30_000 });
const resetUrl = email.link(/\/reset-password\?token=/).href;
await inbox.delete();
```

```ts
// Playwright
import { test, expect } from "@mailroomtest/playwright";

test("password reset", async ({ page, inbox }) => {
  await page.goto("/forgot-password");
  await page.getByLabel("Email").fill(inbox.address);
  await page.getByRole("button", { name: "Send reset link" }).click();

  const email = await inbox.waitForEmail({ subject: /reset your password/i });
  await page.goto(email.link(/\/reset-password/).href);
  await page.getByLabel("New password").fill("n3w-Passw0rd!");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Password updated")).toBeVisible();
});
```

```ts
// Cypress: cypress.config.ts registers tasks in Node; the API key never reaches the browser
import { setupMailroomTest } from "@mailroomtest/cypress/plugin";
export default defineConfig({ e2e: { setupNodeEvents: (on, config) => setupMailroomTest(on, config) } });

// spec
cy.createInbox().then((inbox) => {
  cy.visit("/forgot-password");
  cy.findByLabelText("Email").type(inbox.address);
  cy.contains("button", "Send reset link").click();
  cy.waitForEmail(inbox, { subject: /reset your password/i }).then((email) =>
    cy.visit(email.link(/\/reset-password/).href),
  );
});
```

A timeout error lists the address, inbox id, expiry state, time elapsed and number of polls. It
names each message that did arrive (sender, subject, time) and which matcher field failed. It
includes any delivery events, such as "1 delivery rejected: oversized (1.4 MiB > 1 MiB)", and
gives a checklist of next steps. It never includes bodies or links.

## Cost assumptions ($0/month target)

Cloudflare free-plan limits, from developers.cloudflare.com on 2026-11-30:

| Resource | Free limit | MailroomTest use |
|---|---|---|
| Workers requests | 100,000/day, resets 00:00 UTC | ~6 per test (create, 1–3 long-polls, email delivery, fetch, delete) |
| Workers CPU | 10 ms per invocation (HTTP, email, cron) | **Risk:** MIME parse in `email()`. Measured in MT-1 |
| Workers memory | 128 MB | Messages capped at 1 MiB |
| Subrequests | 50 per invocation | Not needed |
| D1 rows written | 100,000/day | ~6–10 per test, counting inbox, message, index entries and deletes |
| D1 rows read | 5,000,000/day | Small: indexed lookups and long-poll checks |
| D1 queries per invocation | 50 | Long-poll capped at ≤25 checks |
| D1 storage | 500 MB per DB, 5 GB per account | 30 KB × in-flight messages, 15-min default retention |
| D1 row size | 2 MB | Message cap 1 MiB |
| Email Routing | 25 MiB inbound, 200 rules | One catch-all rule |

- **Rough capacity:** D1 writes are the tightest limit, at about **10,000 tests/day**. Workers
  requests come next, at about 16,000 tests/day. Polling every second instead of long-polling
  would bring requests down to about 6,000 tests/day. MT-5 replaces these figures with measured
  ones.
- **Not included:** the domain (already owned) and the app's sending provider. The app pays for
  its own sends, and MT-1 needs any free-tier sender account.
- **If MT-1 shows parsing over ~7 ms p95:** first try lazy parsing, which still costs $0. Only if
  that also fails, use Workers Paid at $5/month. That includes 30 s CPU, 10M requests/month and
  higher D1 allowances.
- When a free daily D1 limit is exceeded, queries fail until 00:00 UTC. The API must turn that
  into a clear 503 with a reset time, not a generic 500.
