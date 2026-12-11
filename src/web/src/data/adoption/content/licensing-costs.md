# Licensing and cost for a university or a small team

## Why this matters to you

OrbitDeck's repository is MIT-licensed (`LICENSE:1-3`), so nothing stops you cloning it, building the two-container stack and running drills with your own students or team at zero licence cost. What the plan catalogue sells is different: not software rights, which the licence already grants, but a durable account identity, a roster and institutional records (`src/shared/commercial.ts:52-72`). Below is what the five plans state, what the code actually enforces today, and where the catalogue's own numbers need care before you quote them to a bursar or a procurement officer.

## What you need

- Nothing, to self-host. The only environment variable `docker compose up` insists on is `TOKEN_REGISTRATION_SECRET` (`docker-compose.yml:70`); the walkthrough is in [lab deployment](lab-deployment).
- For an account: an organisation name, an email address and a password of at least 12 characters (`src/server/src/commercial/accounts.ts:673`).
- No software key, per-seat licence file or activation step (`src/shared/commercial.ts:29-33`).

## Step by step

1. **Read the catalogue, not the marketing.** `src/shared/commercial.ts` is the single source of truth; `docs/pricing.md` transcribes it and says outright that where the two disagree the catalogue wins (`docs/pricing.md:9-12`). The plan ids are fixed and ordered: `community`, `university`, `starter`, `pro`, `enterprise` (`src/shared/commercial.ts:86`).

2. **Understand the billing unit.** Prices are organisation-level annual fees. `PRICE_BASES` is `['free', 'annual', 'contact']` with deliberately no per-seat basis; the named seat is the metered entitlement inside the organisation, never a billable line (`src/shared/commercial.ts:260-271`).

3. **Check what is free on every tier.** `scenarioAuthoring`, `aarCertificateExport` and `federatedMl` are `BASELINE_FEATURES`, not paywalled on any plan — including the anonymous trial (`src/shared/commercial.ts:104-108`). The catalogue's reason: a free tier that cannot run a drill is a demo, not a free tier.

4. **Compare the five plans.** All figures below are exactly what the catalogue stores:

| Plan id | Basis | INR/year | Named seats | Org visibility window |
|---|---|---|---|---|
| `community` | free | 0 | 2 | 30 days |
| `university` | annual | 200,000 | 25 | 365 days |
| `starter` | annual | 600,000 | 100 | 1,095 days |
| `pro` | annual | 1,800,000 | contract term (clamped to 500) | 2,555 days |
| `enterprise` | contact | from 1,000,000 | contract term (clamped to 500) | none |

   Source: `src/shared/commercial.ts:365-485`. USD figures are computed in the catalogue, not stored independently — `Math.round(priceInrYear / 83)`, where 83 is `USD_PLANNING_RATE_INR`, a company planning constant and explicitly not a market claim (`src/shared/commercial.ts:337`). Enterprise is `selfServe: false` with a stored band of `{min: 1,000,000, max: 2,000,000}` INR (`src/shared/commercial.ts:457-467`).

5. **Create the organisation.** `POST /api/commercial/account` with `{name, email, password}` returns 201 with the account, the first named seat and a token carrying the `accountId` claim (`src/server/src/routes/commercial.ts:325-369`). The account lands on `community` whatever you ask for — the route never passes a plan (`DEFAULT_PLAN_ID`, `src/shared/commercial.ts:561`).

6. **Sign seats in.** `POST /api/commercial/session` with `{email, password}` mints an account-scoped token; `GET /api/commercial/entitlements` returns the resolved limits and features for the calling seat (`src/shared/commercial.ts:175-190`). The price list is public: `GET /api/commercial/plans` needs no authentication (`src/server/src/routes/commercial.ts:298-310`).

7. **Move to a paid tier through the billing path only.** `POST /api/commercial/billing/webhook` is HMAC-signed and refuses with 503 when `BILLING_WEBHOOK_SECRET` is unset (`src/server/src/routes/commercial.ts:483-521`). Accepted events: `invoice.paid`, `subscription.plan_changed`, `subscription.suspended`, `subscription.cancelled` (`src/server/src/commercial/billing.ts:59-65`). There is no self-service upgrade endpoint.

## Honest limits

**Plan-level room and trainee ceilings are not enforced in the running product.** `checkRoomLimit` and `checkTraineeLimit` exist in `src/server/src/commercial/entitlements.ts:439` and `:486`, but their only callers are unit tests. Room creation enforces the platform cap `MAX_ROOMS_PER_OPERATOR = 8` (`src/server/src/server.ts:601`, used at `:2588`) and admission enforces `MAX_TRAINEES = 16` (`src/server/src/roomAdmission.ts:51`). A University account therefore gets the same eight live rooms per operator and sixteen trainees per room as a trial seat. What *is* enforced: the named-seat count at provisioning (`PLAN_LIMIT_SEATS`, HTTP 403, `src/server/src/commercial/accounts.ts:693-699`) and two feature gates, `GET /api/commercial/usage` requiring `apiAccess` and `GET /api/commercial/audit` requiring `auditExport` (`src/server/src/routes/commercial.ts:416-421`, `:453-458`).

**The organisation-wide after-action view does not exist yet.** `orgAarVisibilityDays` is defined and rendered but enforced nowhere, and there is no pooled view to enforce it on: `GET /api/aar` returns only records where `record.ownerOperatorId === claims.operatorId` (`src/server/src/server.ts:3247`). Treat "shared room history" as catalogue intent, not shipped behaviour.

**No retention duration is promised.** The after-action store is globally bounded at 10,000 records and a 32 MiB byte budget, oldest dropped first, for every customer alike (`src/server/src/persistence.ts`). A SQLite owner-scoped index (`src/server/src/aarIndex.ts`, added 2026-11-30) keeps each organisation's own records queryable independently of that file cap, so one busy customer cannot push another's records out of the readable window — but the underlying log file still drops oldest-first once the global budget is reached, and no retention duration is committed until a durable store ships.

**Trial history does not persist.** An anonymous mint issues `op-<randomUUID>` per request, so a page reload makes you a different operator with an empty history; only a named seat is durable (`src/shared/commercial.ts:57-63`).

**Enterprise's label does not match its integers.** The catalogue comment and `docs/pricing.md` call the band "₹1–2 cr", but the integer fields the pricing surface actually renders are 1,000,000 to 2,000,000 rupees — ₹10 lakh to ₹20 lakh. Quote the integers.

**There is no route to add a second seat.** `provisionSeat` is called exactly once in the server, from `POST /api/commercial/account`, which creates the first seat (`src/server/src/routes/commercial.ts:339`). No endpoint provisions seats 2 through 25, so a University roster cannot be filled through the shipped API today.


**The training SKU is not purchasable.** `TRAINING_SKU` is ₹5,39,500 / $6,500 per delivery day with `available: false` (`src/shared/commercial.ts:521-539`); it is a services line, not a plan.

**`docs/pricing.md` §8.4 is stale.** It claims no commercial directory or routes exist; the tree contains `src/server/src/commercial/{accounts,billing,entitlements}.ts` and the routes are registered at `src/server/src/server.ts:3707`.

**MIT covers the code, not the datasets.** Dependencies and datasets keep their own licences (`README.md:330-332`); check `docs/open-source-licenses.md` before redistributing a built image.

## Worked example: a University tier for a 25-seat cohort

A lecturer plans a graded FDIR course for 25 students. University is ₹2,00,000 per organisation per year (about $2,410 at the planning rate), with `maxNamedSeats: 25`, `orgAarVisibilityDays: 365`, and `apiAccess` plus `auditExport` on top of the baseline (`src/shared/commercial.ts:385-407`). `docs/pricing.md:157-169` records that every self-serve tier sits below the only published comparable — OpenC3 at $33,000/year per program — measured at the company's own planning rate of 83.

Read the price list from a running stack (nginx publishes 8443 and proxies `/api/` to the gateway, `docker-compose.yml:110-146`; plaintext 8080 exists only under `--profile demo` — add `-k` for the self-signed cert):

```
curl -sk https://localhost:8443/api/commercial/plans | head -c 400
```

Then create the organisation:

```
curl -sk -X POST https://localhost:8443/api/commercial/account \
  -H 'Content-Type: application/json' \
  -d '{"name":"Dept of Aerospace","email":"lead@example.edu","password":"at-least-12-chars"}'
```

The response's `account.planId` reads `community`, not `university`; the ₹2,00,000 tier arrives only through a verified billing event, so budget a manual step or a provider integration rather than a self-serve click. The seat ceiling lives inside `provisionSeat` — the 26th call on a University account throws `PLAN_LIMIT_SEATS` with HTTP 403 (`src/server/src/commercial/accounts.ts:693-699`) — but since no route provisions seats beyond the first, you are effectively running the cohort on trial seats today: 8 live rooms per operator and 16 trainees per room (`TRIAL_LIMITS`, `src/shared/commercial.ts:574-579`). For room roles see [multiseat classroom](multiseat-classroom); for student names, [student data privacy](student-data-privacy); for the self-hosted route, [lab deployment](lab-deployment).