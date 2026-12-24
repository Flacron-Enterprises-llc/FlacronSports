# Multicloud web-tier mirrors (Azure + IBM)

Same pattern as the other Flacron apps. **Web tier only**: the backend (ECS behind API Gateway), Firestore, the jobs and
the Stripe webhook stay on AWS/Firebase, and the primary site `https://flacronsport.com` stays on Amplify (`amplify.yml`).
Azure and IBM run a copy of the same Next.js app (`Dockerfile.web`) that forwards `/api/*` to the AWS backend
(`API_ORIGIN`), exactly as Amplify does. The backend image (`Dockerfile`, `BACKEND_ONLY=true`) is unchanged.

| Cloud | Resources | URL |
|---|---|---|
| Azure (eastus) | RG `rg-flacronsports-prod`: ACR `acrflacronsports` (Basic, newest 3 images kept by the workflow), Log Analytics `log-flacronsports-prod` (30 d), Container Apps env `cae-flacronsports-prod`, app `ca-flacronsports-web-prod` (0.5 vCPU / 1 GiB, min 0 / max 3), identity `id-flacronsports-web-prod` (AcrPull). Deployer app registration `gh-flacronsports-azure-deployer` (OIDC, Contributor on the RG + AcrPush on the ACR). | GitHub env `azure-production` → `WEB_URL` |
| IBM (us-east) | Resource group `FlacronSports`, Code Engine project `flacronsports-prod`, app `flacronsports-web` (min 0 / max 3), images in `icr.io/flacronsports` (retention: newest 3), pull secret `icr-flacronsports-pull-global`, service IDs `flacronsports-puller` / `flacronsports-deployer`. URL https://flacronsports-web.2iqs00tawlfk.us-east.codeengine.appdomain.cloud | GitHub env `ibm-production` → `WEB_URL` |

## Rules

- Mirrors are secondary: `APP_BASE_URL` = the primary, so the canonical/hreflang `Link` headers, the sitemap and
  share links point at flacronsport.com. `SITE_MIRROR=true` (set only in `Dockerfile.web`) makes `robots.txt` disallow
  everything, adds `robots: noindex, nofollow` to every page and `X-Robots-Tag: noindex, nofollow` to every response.
  Amplify never sets it.
- `/deploy-version.json` on a mirror carries the commit it was built from. `/api/health` there is the AWS backend's.
- Scale to zero everywhere (the first request after idle takes a few seconds).
- The browser only ever calls the mirror's own origin (`/api` is proxied server-side), so the backend needs no CORS
  change. Every mirror hostname must be in Firebase Auth authorized domains (project `flacronsport`) and in the
  Growth Engine app's allowed domains.

## Pipeline

`.github/workflows/deploy-multicloud.yml` runs by itself after every successful `Deploy backend` run on `main` (that
workflow runs for every push except mobile-only ones, web-only pushes included), or by hand with an optional
`rollback_sha`. It builds `Dockerfile.web` once, scans it with Trivy, pushes to ACR and ICR, deploys each cloud, checks
`/deploy-version.json` = the commit, key pages, `/api/health`, noindex and the canonical, and rolls back on failure.
The IBM job runs only when the repository variable `IBM_ENABLED=true`.

Web-only pushes: the `changes` job in `deploy.yml` skips the backend image build and ECS rollout when every changed
path is web-only (pages under `app/[locale]`, `components`, `hooks`, `public`, `fonts`, styles, `lib/site.ts`,
`lib/marketing.ts`, mirror files, docs, tests, workflows). Amplify and the mirrors still deploy. Anything else, or a
manual run, redeploys the backend first.

Repository variables used: `API_ENDPOINT`, `APP_BASE_URL`, `IBM_ENABLED`.
Environment `azure-production`: `AZURE_CLIENT_ID`, `AZURE_TENANT_ID`, `AZURE_SUBSCRIPTION_ID`, `AZURE_RG`, `AZURE_ACR`,
`AZURE_CONTAINERAPP`, `WEB_URL`. Environment `ibm-production`: secret `IBM_CLOUD_API_KEY` (set by the bootstrap, the
deployer service ID's key), variables `IBM_REGION`, `IBM_RESOURCE_GROUP`, `IBM_CE_PROJECT`, `ICR_NAMESPACE`, `IBM_APP`,
`WEB_URL`.

## Bootstrap (idempotent)

```
bash infra/azure/bootstrap.sh     # az login first; prints the azure-production variables
export IBMCLOUD_HOME=F:/dev-data/ibmcloud-home/flacronsports
ibmcloud login --sso && ibmcloud target -r us-east
bash infra/ibm/bootstrap.sh       # prints the ibm-production variables; stores IBM_CLOUD_API_KEY itself
gh variable set IBM_ENABLED --body true --repo Flacron-Enterprises-llc/FlacronSports
```
