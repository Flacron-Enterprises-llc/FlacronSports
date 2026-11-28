# FlacronSport

Multi-sport scores, authorized viewing options and match coverage. A product of Flacron Enterprises LLC. App ID: `flacron-sport`.

## Run locally

```bash
npm ci
cp .env.example .env.local   # fill in names only you have keys for; never commit it
npm run dev                  # http://localhost:3000
```

Every `/app` page needs a signed-in, verified account with a plan or a staff role (D-034). Locally, leave `API_ORIGIN` empty and the server reads providers directly with your own keys. Without `THESPORTSDB_API_KEY` the service uses the provider's public test key, which returns only a few real events per query, and marks the feed as limited. There is no sample or mock data.

## Environment

All variable names are in `.env.example`, with what each does. Provider keys are server-only. Production values live in AWS Secrets Manager and reach the ECS task through the stack in `infrastructure/aws/flacron-sport.yml`.

## Verify

```bash
npm run typecheck
npm test
npm run build
```

## Deploying

Push to `main`. The pipeline runs tests, builds the ECS image, smoke-tests, mirrors to CodeCommit and releases Amplify. Details and rollback: `docs/DEPLOY_AND_ROLLBACK.md`.

## Documentation

- `docs/ARCHITECTURE.md` how data flows from providers to pages
- `docs/SPORTS_PLATFORM_AUDIT.md` the 2026-11-29 audit
- `docs/QA_FINDINGS.md` browser findings, reproduction steps and fixes
- `docs/PROVIDER_MATRIX.md` sources, quotas, costs and gaps
- `docs/STREAMING_POLICY.md` what video may be shown and how sources are approved
- `docs/IMPLEMENTATION_LOG.md` changes, tests run and what is left

## Project status

Status is tracked with evidence, not in this file: `WORK_STATE.md`, `REQUIREMENTS_STATUS.md`, `AUDIT_EVIDENCE.md`, `DECISIONS.md`.

## Structure

- `app/[locale]` pages. English has no prefix, French lives under `/fr`.
- `app/api` server routes. Identity comes only from verified Firebase tokens.
- `lib/billing` plan matrix, entitlements and Stripe webhook logic.
- `lib/sports` shared event schema and provider adapter.
- `lib/video` viewing-rights decision.
- `lib/legal` published policy text.
- `tests` unit tests. Fixtures there are synthetic and never ship.
