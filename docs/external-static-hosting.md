<!-- SPDX-License-Identifier: Apache-2.0 -->

# External static hosting

GitHub Pages (and GitLab Pages for GitLab-hosted repositories) is the default
publishing target for small report sites and getting started. Living Proof Labs
reports are plain static files (HTML, CSS, browser JavaScript, JSON, video, and
recording files), so the hosting step is swappable when a site outgrows Pages
size limits.

## When to stay on Pages, and when to switch

Stay on GitHub Pages (or GitLab Pages) while the complete published site fits
comfortably under the platform limit and you need zero extra infrastructure.

Switch to an external static host or object store (such as Amazon S3,
Cloudflare R2, or Google Cloud Storage behind a Content Delivery Network (CDN))
when you hit or expect to hit these limits:

- **GitHub Pages** caps published sites at about 1 GB. By default,
  `livingproof report versioned` enforces `--max-site-size-mb 950` (950,000,000
  bytes) so deployments fail cleanly before reaching the hard limit.
- **Large multi-scenario suites** consume that budget quickly. In Living Proof
  Labs release qualification, a single 121-case version is about 235 MB even
  with compressed evidence and trial data, so GitHub Pages can retain only
  about 3 versions at once (see
  [release-qualification issue 118](https://github.com/Living-Proof-Labs/release-qualification/issues/118)
  and
  [release-qualification issue 121](https://github.com/Living-Proof-Labs/release-qualification/issues/121)).
- **GitLab Pages** also enforces platform size limits; consult your GitLab
  instance's Pages quota before committing to long versioned retention.

Before moving off Pages, try the lower-friction steps first:

1. Enable evidence compression (`compress-evidence: 'true'`, or `--compress` on
   `livingproof report versioned`).
2. Enable trial-data compression (set `compress-trial-data` to `'true'`, or use
   `--compress-trial-data`), noting that plain HTTP clients must read
   `evidence-manifest.json` to locate and decode compressed trial JSON.
3. Reduce `keep-versions` (`--keep`) if fewer historical versions are enough.

## Required static-host contract

Any static host, object store, or CDN must satisfy these rules so the report
viewer, versioned carry-forward, and review links work identically to Pages.

### Directory layout

The assembled site uses this relative layout (at the domain root or under a
fixed subpath prefix such as `/my-robot/`):

```text
/
  .nojekyll
  index.html                  # rolling viewer (default-branch history)
  index.json                  # rolling run catalog (mutable)
  404.html                    # site-level missing/pruned-version page (mutable)
  runs/<run-id>/...           # rolling run payloads and media
  reports/                    # present when publishing versioned reports
    index.html                # published version list (mutable)
    index.json                # version catalog with pruned_for_size (mutable)
    <version>/
      index.html              # versioned viewer (immutable once released)
      index.json              # version run catalog (immutable once released)
      files.json              # SHA-256 manifest of stored bytes (immutable)
      evidence-manifest.json  # present when compression is enabled (immutable)
      runs/<run-id>/...       # run JSON, evaluator outputs, video, MCAP
```

Trailing-slash directory URLs (`/`, `/reports/`, and `/reports/<version>/`)
must resolve to that directory's `index.html`. On object-store CDNs, configure
a subdirectory index rewrite (for example, a CloudFront Function, a Cloudflare
Worker or URL rewrite rule, or a Google Cloud Storage website suffix) because
a single root default object usually rewrites only `/`, not `/reports/` or
`/reports/1.2.3/`.

### Version retention and protection

Use `livingproof report versioned` (available in
[livingproof-reporter v5.19.0](https://github.com/Living-Proof-Labs/livingproof-reporter/releases/tag/v5.19.0)
and later; `--preserve-previous` landed in
[v5.23.0](https://github.com/Living-Proof-Labs/livingproof-reporter/releases/tag/v5.23.0),
latest inspected release
[v5.25.2](https://github.com/Living-Proof-Labs/livingproof-reporter/releases/tag/v5.25.2))
or [report-action v1.13.3](https://github.com/Living-Proof-Labs/report-action/releases/tag/v1.13.3)
to maintain the exact same retention contract on external storage:

- `--keep` (default `10`): maximum number of newest unprotected versions to
  retain.
- `--protect <version>` (repeatable; `protect-versions` in `report-action`):
  versions that are never pruned and do not count toward `--keep`. Pass the
  complete list on every publication.
- `--max-site-size-mb` (default `950`, where 1 MB = 1,000,000 bytes): set this
  to the budget you want for your bucket or quota; `livingproof report versioned`
  accepts any positive finite number. Always keep this bounded rather than
  unbounded so runaway growth fails loudly.
- `--previous-site <url>` (or `--previous-dir <path>`): carries earlier
  versions forward byte for byte without rerunning verification, verifying
  stored bytes against `files.json`.

> **Note:** At the time of writing, the template `RUNTIME` image
> (`livingproof:17.9.33`) ships `livingproof-reporter` `5.17.0` (which predates
> `livingproof report versioned`) and `livingproof-results` `4.10.16`, and
> `.github/workflows/verify-and-report.yml` pins `report-action` `v1.10.1`
> (which does not expose versioned-report inputs). To publish
> `/reports/<version>/` through `report-action`, bump `report-action` to
> `v1.13.3` (or newer) and pass `reporter-version: '5.25.2'` with
> `results-version` at `4.11.0` or newer (required by
> `livingproof-reporter v5.25.2`), or upgrade `RUNTIME` to a qualified image
> that bundles compatible versions.

### Stable `#run=` links and `404.html`

- Run links use URL fragments (`#run=<run-id>` and
  `#run=<run-id>&evaluator=<evaluator-id>`) and relative `run/<run id>/` paths.
  Do not strip fragments or redirect `/reports/<version>/index.html` in a way
  that discards `#run=...`.
- Serve `/404.html` with **HTTP status `404`**, never HTTP `200`. A single-page
  application fallback that returns `200` breaks pruned-version detection and
  makes missing files look like successful downloads to
  `--previous-site`.
- When a path under `/reports/<pruned-version>/` is requested, the script in
  `404.html` displays the "This versioned report is no longer published" notice
  and links back to `reports/`. For missing paths outside `reports/`, the
  recovery link uses the page's canonical link or the path prefix from
  `--previous-site`.

### HTTP headers and byte integrity

Configure these HTTP headers at the object store or CDN:

| Path or file | Required behavior |
| --- | --- |
| `*.html` | `Content-Type: text/html; charset=utf-8` |
| `*.json` | `Content-Type: application/json; charset=utf-8` |
| `*.js` | `Content-Type: text/javascript; charset=utf-8` |
| `*.css` | `Content-Type: text/css; charset=utf-8` |
| `*.woff2` | `Content-Type: font/woff2` |
| `*.webm` | `Content-Type: video/webm`, `Accept-Ranges: bytes` (needed for video seeking) |
| `*.mcap` | `Content-Type: application/octet-stream`, `Accept-Ranges: bytes` |
| `*.report-gz` | `Content-Type: application/gzip` with **no** `Content-Encoding: gzip` header (identity transport encoding) |
| `/reports/<version>/**` | `Cache-Control: public, max-age=31536000, immutable` (once a version is finalized) |
| `/index.html`, `/index.json`, `/reports/index.html`, `/reports/index.json`, `/404.html` | `Cache-Control: no-cache` (or short Time To Live (TTL) such as `max-age=60, must-revalidate`) |

Default object-store CLI MIME guessing on Linux may omit `; charset=utf-8` on
text assets and upload `.mcap` as `binary/octet-stream`; set explicit
`--content-type` flags or CDN header rules if strict header matching is needed.
The critical integrity rule is forcing `*.report-gz` to `application/gzip` with
no `Content-Encoding: gzip`.

**Why `*.report-gz` must not carry `Content-Encoding: gzip`:** The viewer's
browser loader (`report_storage.js`) inspects the raw gzip magic bytes and
decompresses via `DecompressionStream("gzip")`. On `HEAD` requests,
`livingproof report versioned --previous-site` accepts `Content-Length` only
when `Content-Encoding` is empty or `identity`; otherwise it falls back to
`GET`, where SHA-256 verification fails if the bucket or CDN transformed the
stored bytes listed in `files.json`. Also disable automatic CDN minification
or recompression on `/reports/`.

If a separate web origin reads report artifacts directly, configure Cross-Origin
Resource Sharing (CORS) for `GET` and `HEAD` (including `Range` request headers
for video). For private repositories or internal robots, keep the bucket
private behind an authenticated CDN or signed-URL gateway rather than making
the bucket public.

## GitHub Pages and GitLab Pages remain the defaults

- **GitHub Pages (default here):** Leave repository variable
  `REPORT_DEPLOY_TARGET` unset (or set it to `github-pages`). The
  `deploy-report` job in
  [`.github/workflows/verify-and-report.yml`](https://github.com/Living-Proof-Labs/verification-report-template/blob/main/.github/workflows/verify-and-report.yml)
  publishes to GitHub Pages unchanged.
- **GitLab Pages:** GitLab Pages remains the default target for the separate
  GitLab template effort tracked in
  [livingproof issue 557](https://github.com/Living-Proof-Labs/livingproof/issues/557)
  and
  [livingproof issue 561](https://github.com/Living-Proof-Labs/livingproof/issues/561).
  When a GitLab-hosted site outgrows GitLab Pages, its final `pages` deploy job
  can run the same safe upload commands shown below against S3, R2, or GCS.

## Switching this template to an external host

The verification, saving, reporting, and review-history jobs stay identical and
keep minimal permissions (`contents: read`, `actions: read`) with zero cloud
write credentials. Only the final `deploy-report` job changes.

1. **Create a bucket and CDN** that satisfy the
   [static-host contract](#required-static-host-contract), including directory
   index rewrites and HTTP `404` responses serving `/404.html`.
2. **Set up short-lived credentials** (prefer OpenID Connect (OIDC) federation
   for Amazon Web Services and Google Cloud; use a bucket-scoped token for
   Cloudflare R2). Scope write access to the target bucket and prefix only.
3. **Set repository variable `REPORT_DEPLOY_TARGET` to `external`** in
   **Settings → Secrets and variables → Actions → Variables**.
   - Any value other than `github-pages` (or empty) or `external` fails the
     workflow explicitly.
   - When set to `external`, both `verify-and-report` and
     `republish-reviewed-history` skip `upload-pages-artifact` and upload the
     assembled site as `livingproof-static-site-<run_id>-<run_attempt>`
     (intentionally distinct from `livingproof-report-site-`, which
     `submit-review.yml` and `prepare-review-history` reserve for review
     history).
   - The default `deploy-report` GitHub Pages job is skipped cleanly.
4. **Replace the `deploy-report` job** in
   `.github/workflows/verify-and-report.yml` with the matching reference snippet
   for your provider (Amazon S3, Cloudflare R2, or
   Google Cloud Storage). Pin every
   third-party action to an exact published version tag and full commit SHA.
   Keep `concurrency` with `cancel-in-progress: false` so deploys serialize.
5. **Run `Verify and report` manually** with **Publish the report to the
   configured deploy target** checked, then confirm the live URL opens, `#run=`
   links work, and a missing path returns HTTP `404` with `404.html`.

### Human and AI review flow

`submit-review.yml` and `republish-reviewed-history` continue to work without
changes because the AI Agent review prompt derives the run's HTTPS URL from the
page the reviewer opened (no hardcoded report URL is needed in workflows), and
`prepare-review-history` reads saved Results and `livingproof-report-site-`
artifacts from GitHub Actions. When a review succeeds on the default branch,
`republish-reviewed-history` uploads the updated `livingproof-static-site-`
artifact and your replacement `deploy-report` job republishes it.

## Safe upload order and pruning for versioned reports

Never run a blind `sync --delete` against the bucket root before verifying the
new indexes: a partial upload or failed carry-forward could delete live
historical reports or break readers mid-deploy.

When publishing versioned reports with `livingproof report versioned`:

```sh
# 1. Build versioned reports using a released reporter (v5.25.2 or newer).
#    Pass the complete --protect list on every publication.
livingproof report versioned \
  --version "${REPORT_VERSION}" \
  --viewer-dir "${SITE_DIR}" \
  --output "${SITE_DIR}/reports" \
  --previous-site "${PUBLIC_SITE_URL}" \
  --keep 10 \
  --protect 1.0.0 \
  --max-site-size-mb 5000 \
  --compress-trial-data
```

Upload in this order (apply the same order in your deploy job):

1. **Versioned files under `reports/`** (excluding `reports/index.html`,
   `reports/index.json`, and `*.report-gz`) with immutable caching.
2. **Compressed `*.report-gz` files under `reports/`** with
   `Content-Type: application/gzip`, **no** `Content-Encoding: gzip`, and
   immutable caching.
3. **Rolling assets** (everything outside `reports/`, excluding `index.html`,
   `index.json`, `404.html`, and `*.report-gz`), plus rolling `*.report-gz` with
   `Content-Type: application/gzip` and no `Content-Encoding: gzip`.
4. **Mutable pointers last** (`404.html`, `reports/index.html`,
   `reports/index.json`, `index.html`, and `index.json`) with
   `Cache-Control: no-cache`.
5. **Invalidate CDN cache paths** for `/`, `/index.html`, `/index.json`,
   `/reports/`, `/reports/index.html`, `/reports/index.json`, and `/404.html`.
6. **Verify and then prune:** Confirm the new `reports/index.json` and `#run=`
   links return HTTP `200`, and only then remove version prefixes under
   `reports/` that `livingproof report versioned` reported as pruned (never
   remove protected versions or the current version).

To republish the rolling viewer or site pointers without adding a new version,
pass `--preserve-previous` with the same `--previous-site`, `--keep`,
`--protect`, and `--max-site-size-mb` flags:

```sh
livingproof report versioned \
  --preserve-previous \
  --output "${SITE_DIR}/reports" \
  --previous-site "${PUBLIC_SITE_URL}" \
  --keep 10 \
  --protect 1.0.0 \
  --max-site-size-mb 5000
```

## Provider settings summary

| Provider | Directory index rewrite | HTTP `404` page | Byte ranges (`Accept-Ranges`) | Credentials in GitHub Actions |
| --- | --- | --- | --- | --- |
| **Amazon S3 + CloudFront** | CloudFront Function rewriting trailing `/` to `/index.html`, or an S3 static website endpoint behind CloudFront (the S3 website endpoint itself is HTTP-only) | CloudFront custom error response (`404` → `/404.html`, HTTP status `404`) or S3 website error document | Supported natively by S3 and CloudFront | OIDC (`id-token: write`) + Identity and Access Management (IAM) role scoped to bucket prefix |
| **Cloudflare R2 + Custom Domain** | Cloudflare Worker or URL rewrite rule appending `index.html` on trailing `/` | Return `/404.html` body with HTTP status `404` from the Worker | Supported natively by R2 | Bucket-scoped R2 API token stored as repository secrets |
| **Google Cloud Storage + Cloud CDN** | Bucket website configuration (`main_page_suffix = index.html`) behind Cloud Load Balancing (applies to public/anonymous backend-bucket reads) | Bucket website configuration (`not_found_page = 404.html`) returning HTTP `404` | Supported natively by Cloud Storage | Workload Identity Federation (OIDC, `id-token: write`) |

## Verification scope and limitations

The local static-host contract (versioned `/reports/<version>/` layout,
`--previous-site` carry-forward over HTTP, `--keep` and `--protect` retention,
`--max-site-size-mb` fail-closed enforcement, `--preserve-previous` over HTTP,
`404.html` served with HTTP `404`, compressed `*.report-gz` served without
`Content-Encoding: gzip` and verified against `evidence-manifest.json` and
`files.json` SHA-256 digests, and `HEAD` `Content-Length`) was verified via
`livingproof_reporter.versioned.build_versioned` (`livingproof-reporter`
`v5.25.2`) against a local HTTP server. Provider deploy jobs for Amazon S3, Cloudflare R2, and Google Cloud Storage
have not been executed against live cloud buckets or CDNs.
