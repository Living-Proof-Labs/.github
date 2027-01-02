# Repository operations

Use this guide to register repositories, audit their settings, and run the
review-gated apply workflow. It complements the
[manual GitHub App setup](github-app-bootstrap.md), which explains the
credential and environment configuration.

## Local interface

| Task | Use |
| --- | --- |
| `task` | List organization operations |
| `task setup` | Install pinned local Node on supported Debian hosts |
| `bash tools/task.sh verify` | Validate the inventory and run unit tests |
| `task github:settings:report` | Read-only report; existing drift does not change its exit status |
| `task github:settings:check` | Read-only audit; drift or unverified state fails |

In the shared devcontainer, Task and Node 24 are already installed. On a host
without them, install Task 3.54.0 and run `bash tools/setup.sh` once for pinned
Node, then use `task <task>` or `bash tools/task.sh <task>`. Node stays in
`.tools/`; setup neither uses `sudo` nor changes a shell profile.

## Settings ownership

This checkout owns `config/github/repository-policy.json`, the audit tool,
controllers and their tests. Policy changes and implementation changes are
reviewed together here. Audit, preview and apply load local files; none fetches
settings code or policy from collaboration-guidelines. The workflow still binds
preview and apply to the same reviewed source revision and policy digest.

## Register a repository

1. Add the repository name to
   [`config/github/repositories.json`](../config/github/repositories.json).
2. Update the App installation selection when access is intentionally scoped to
   selected repositories.
3. Run `bash tools/task.sh verify` and open a pull request.

The inventory is the only organization-wide repository list. Do not duplicate
it in policy tooling or another repository.

## Organization Discussions

Discussions stay disabled by default. The reasoned
`discussions_enabled_exceptions` entry enables them only on `.github`, which
hosts the organization-wide discussion space. Apply plans, readback and audit
results use this same per-repository expectation. Other repositories keep
`has_discussions: false`; enabling the organization space does not enable them.

## Interpret audit results

| Result | Meaning | Next step |
| --- | --- | --- |
| Pass | Automated measurement matches policy | None |
| Failure | An observable, programmatically manageable setting differs | Review and use the apply workflow when authorized |
| Warning | A dated manual observation conflicts with policy | Correct it manually and refresh evidence |
| Unverified | The setting cannot be read or has no current observation | Obtain the required read access or record a fresh manual observation |
| Error | The audit encountered an unexpected application programming interface (API) or execution error | Diagnose before treating the setting as compliant |

The strict audit compares `pages.https_enforced` on a repository that already
has a Pages site. A repository with no Pages site is not an Enforce HTTPS
failure by itself, but required Pages absence counts as Pages drift. Inaccessible
Pages is unverified. The local policy lists `website`
in `pages.https_enforced_exempt` with reason `HTTPS terminated at Cloudflare`.
That repository is reported as `exempt (HTTPS terminated at Cloudflare)` and
is not drift. The exemption list must be non-empty, and it is accepted only
when `pages.https_enforced` is true. When a non-exempt site exists and
`pages.https_enforced` cannot be read, strict mode is incomplete (exit 3):
the summary names the unknown value, and the audit is not compliant. The
unknown value is not counted as drift. Confirmed drift still counts; if
unknown evidence and drift are both present, the exit stays incomplete and
the summary keeps the difference count. Report mode prints that same
incomplete summary and exits 0.

The strict main/scheduled audit and normal reconciliation share the same
non-weakening ruleset resolver. Protection that meets or exceeds the baseline
passes both; weaker or missing protection is drift, and inaccessible or conflicting
protection is unverified. The read-only wrapper replaces the local audit helper's
exact ruleset comparison before rendering the summary and JUnit, while retaining
all other setting evidence and dated manual observations. It does not perform
ruleset writes or expand token permissions.

UI-only evidence lives in
[`config/github/manual-settings-evidence.json`](../config/github/manual-settings-evidence.json).
It is dated evidence, not a current API measurement.

## Apply a reviewed change

Merging a change under `config/github/**` or to
`.github/workflows/apply-repository-settings.yml` onto protected `main`
automatically runs **Apply repository settings** with `scope=all`: preview,
apply the saved plan, and strict readback in one serialized run (sharing the
`repository-settings` concurrency group with `reconcile-pypi.yml` with
`queue: max` (up to GitHub's 100-run queue limit) and `cancel-in-progress: false` so back-to-back merges queue
instead of cancelling pending runs, while `reconcile-pypi.yml` still refuses
writes if protected `main` moved). Readback is skipped if preview fails or the
run is cancelled, and still runs after apply succeeds or fails so partial write
state is reported. On `push` to `main`, `Strict repository settings audit`
waits up to 20 minutes for any same-commit `apply-repository-settings.yml` push
run touching those paths (falling back to a short discovery check when the
previous commit is unavailable) before minting its audit token; if the apply run
finishes without success or never appears, it logs a warning and still runs the
strict live audit. PyPI environment writes remain owned by
`reconcile-pypi.yml`; in `all` mode PyPI drift is report-only. If a change only
modifies `config/github/pypi-activation.json`, `apply-repository-settings` may
still report PyPI drift if it runs before `reconcile-pypi.yml` finishes.

For manual reruns or read-only previews, open **Actions → Apply repository settings → Run workflow**
on `main`. **Apply** defaults to false. **Scope** defaults to `pypi`, the bounded Python
environment rollout described below; `all` selects the full-inventory
controller (also used automatically on protected `main` pushes touching
`config/github/**` or `.github/workflows/apply-repository-settings.yml`; merging
the reviewed pull request is the approval). There is no
repository selector. Full reconciliation includes general settings, sponsorships, known
immutable-release state, Pages setup and HTTPS. Repository-specific HTTPS
exceptions come from the local policy manifest with validated names and reasons.
The `website` exemption leaves HTTPS unmanaged, never disabled.

For a manual dispatch, review the JSON plan and per-repository summary before dispatching apply. A dispatch
creates its own fresh preview; it does not reuse a previous run’s observed plan.
For `pypi` apply, supply `approved_pypi_digest` from the prior read-only protected-main
preview summary. The controller collects and compares the whole current batch to
that canonical SHA-256 before any write; a same-run artifact alone cannot approve
changed state. The `pypi` scope also independently refuses unexpected existing grants,
limiting the initial rollout to no-ops, absent creation and restrictive empty resume.
`repository-administration` is restricted to `main` and has no required reviewers.
The plan binds source, implementation bytes,
inventory, policy, identity and writable observations. Global binding changes
refuse all writes; stale repository evidence blocks that repository, while later
entries continue. Every write has a fresh state check and readback. After a successful settings
write, a readback that exactly repeats the complete known pre-write snapshot
can be read again after 1, 2 and 4 seconds. Writes are never repeated. Only an
exact expected whole-settings snapshot allows the settings loop to continue;
unknown values, read errors or unrelated changes stop it immediately. A mismatch
that outlasts the read budget remains a failure even if the final audit passes.
The JSON and JUnit reports retain `settingsReadbacks`: the setting, before and
expected snapshots, each observed snapshot (or read error), attempt number,
delay and outcome. Existing credential redaction covers these artifacts and
standard output. Final strict verification and per-repository isolation remain
required. Unknown
immutable state never authorizes enabling it. Rulesets are reconciled without lowering protection: create missing named
repository rulesets, preserve extra rules, retain higher review counts and
stricter review flags, intersect merge methods and preserve branch coverage.
Each ruleset action has an exact saved-plan check before writing and fresh
readback. Newly readable ruleset state cannot authorize an unreviewed action;
unrelated reviewed work can continue.

Bypass actors, excluded branches, inherited or unknown ownership, incomplete
fields and incompatible merge methods remain explicit unresolved results. Hidden
bypass details at preview therefore prevent that update. This is a real access
boundary, not a successful reconciliation. No new token grant is included.
The only supported repository-specific exception schema is the local policy's
HTTPS `repo`/`reason` entries; generic overrides are not implemented.

The full local interface is:

```sh
task github:settings:reconcile -- --dry-run --plan-output artifacts/settings-plan.json
task github:settings:reconcile -- --apply --expected-plan artifacts/settings-plan.json
```

Preview and apply both use the `repository-administration` environment. It is
restricted to `main` and has no required reviewers. On manual dispatch, preview
(`apply=false`) and apply (`apply=true`) both start from `main` without waiting
for a reviewer; on `push` to protected `main`, preview, apply, and readback run
in sequence in the same run.
Preview requests a short-lived Administration write / Pages read token because
GitHub withholds ruleset bypass actors without write-level access. Its planner
disables REST writes and GraphQL mutations. Apply uses the same environment
with Pages write access. The `.github` `main` branch requires 0 approving
reviews (ruleset 26190028, `required_approving_review_count` 0). The protection
is the merge queue and the required `Repository verification gate` check, plus
this main-only deployment branch rule: only `main` can use
`REPO_ADMIN_APP_PRIVATE_KEY`. Anyone who can merge a change under
`config/github/**` or `.github/workflows/apply-repository-settings.yml` onto
`main`, or dispatch the workflow on `main`, can run apply. The shared App key
can mint broader tokens, so trusted-main access remains a security boundary;
see the [App guide](github-app-bootstrap.md).

Partial failures and certificate-not-ready remain unresolved, with a nonzero
apply exit and full-inventory readback. JSON, JUnit and summaries are retained
for 14 days. Compliant repositories receive no writes. A partial run needs a
fresh reviewed preview before retry. GitHub cannot atomically bind these reads
to writes; external changes in that interval remain a risk. Pages setup does not
deploy content. Manual-only settings remain explicitly unverified by this controller.

## Release qualification Pages

Use the single-repository Pages plan and apply for this repository, not a fleet-wide write:

```sh
task github:pages:setup -- --repo release-qualification --dry-run --plan-output pages-plan.json
# Review the plan before applying it.
task github:pages:setup -- --repo release-qualification --apply --expected-plan pages-plan.json
```

The Pages controller manages the source and HTTPS policy, not deployment
environments. Keep `release-qualification`'s `github-pages` environment restricted
to the exact `main` branch (no tag rules) and verify it separately. Applying
repository settings does not deploy or verify the qualification manual.

## Apply the local policy with a token

[`scripts/apply-repo-policy`](../scripts/apply-repo-policy) compares the policy
checked in
[`config/github/repository-policy.json`](../config/github/repository-policy.json)
with every repository from `GET /orgs/Living-Proof-Labs/repos`. `--dry-run`
prints `current -> desired` and does not write. `--apply` writes only settings
that differ. The credential is `GH_TOKEN` in the environment: a personal
access token or a dedicated repository-settings App installation token with
separately approved settings authority. Rivet's engineering App has no
Administration grant and is not the settings credential. The command lists
repositories with the organization endpoint and does not call `/user`.

Token permissions, the Pages Enforce HTTPS field, and examples are in the
[repository README](../README.md#apply-repository-policy). The workflow above
remains the environment-gated apply path. The local policy sets
`pages.https_enforced` and exempts `website`. The command applies that boolean
on other repositories that already have a Pages site, and it does not send
Enforce HTTPS for an exempt repository. A Pages write that GitHub rejects is
reported for that repository; the command continues with the others.

## Automation behavior

Pull requests run an informational, secret-free report. Trusted `main`, manual
dispatch, and the daily schedule run the strict audit through
`repository-audit`; they fail for drift or unverified state and retain JUnit
artifacts for 14 days. The schedule is `16:17` Coordinated Universal Time
(UTC): 02:17 Australian Eastern Standard Time or 03:17 Australian Eastern
Daylight Time. GitHub cron does not track daylight-saving transitions.

No audit auto-remediates drift. Merging a reviewed change under
`config/github/**` or `.github/workflows/apply-repository-settings.yml` onto
protected `main` triggers the apply workflow automatically; manual dispatch
remains available for reruns or previews.


## Required checks: capability and staged adoption

Queue enrollment and required-check enrollment are separate. The desired policy
requires a trusted completeness gate, bound to GitHub Actions App `15368`, on
every active merge-queue repository that already reports one on `merge_group`:

- `.github`: `Repository verification gate`
- `livingproof-booster-t1`, `livingproof-unitree-g1`, and `livingproof-unitree-go1`: `Robot verification gate`
- `livingproof-sim-gazebo`: `Gazebo verification gate`
- `collaboration-guidelines`, `living-proof-labs.github.io`, `livingproof`,
  `livingproof-common`, `livingproof-evaluator`,
  `livingproof-evaluator-run`, `livingproof-evaluator-scenario`, `livingproof-reporter`,
  `livingproof-results`, `livingproof-results-github-actions`, `livingproof-sim-mujoco`,
  `livingproof-verifier`, `livingproof-worlds`, `report-action`, `robot-capability-specs`,
  `verify-action`, and `website`: `Repository verification gate`,
  an always-running job in the principal verification workflow that needs every
  verification job and fails on any failure or cancellation. Only skips listed per event in
  that job's `ALLOWED_SKIPS` pass; jobs that cannot run on `merge_group` (version and manual
  jobs behind the shared release candidate) are listed there, so the pull-request run is the
  full enforcement and the merge-group run confirms the combined commit still builds.
- `livingproof-health` and `livingproof-evaluator-health` are left to Keel (the Health area) and
  stay unenrolled until each has an always-running completeness gate.

All canonical repositories remain enrolled in merge queues. A required check is
not added when the repository has no completeness gate, or when that gate does
not run on `merge_group`; requiring such a context would stall the queue. The two
Health repositories need a workflow change before policy enrollment. Checks
outside the enrolled contracts remain informational; they are not silently
promoted into blocking requirements.

The robot contract is a new stage under [issue 98](https://github.com/Living-Proof-Labs/.github/issues/98),
not a claim that the earlier fleet queue apply enforced robot tests. Its gate
requires the full native amd64/arm64 Test matrix to succeed, including on
`merge_group`. Failed, cancelled or unexpectedly skipped matrix results fail the
gate. The queue tests the combined candidate commit; strict branch-update checks
remain disabled. This is pipeline health, not a passing robot capability verdict.

The robot policy still requires a fresh preview from `main`, review of every action
in that preview, and live readback. `repository-administration` is restricted to
`main` and has no required reviewers. The current rollout evidence and
remaining verification are recorded in [the ledger](required-check-rollout.md).

The `.github` pilot has retained real queue-trial evidence:
[apply/readback](https://github.com/Living-Proof-Labs/.github/issues/108#issuecomment-6906158990)
and [independent real queue trials](https://github.com/Living-Proof-Labs/.github/issues/102#issuecomment-6907470862).
Fleet queues are **live and verified across all 20 repositories** by
[apply and strict readback 43829155236](https://github.com/Living-Proof-Labs/.github/actions/runs/43829155236).
See the [delivery and historical candidate ledger](required-check-rollout.md) and the
[fleet queue rollout](fleet-queue-rollout.md) for delivered scope,
required-contract readiness and the fresh-plan review boundary.

The selected context is this repository's **Repository verification gate** in
`verify.yml`. It always runs after all six verification jobs, requires success
from each applicable job, and rejects missing, failed, cancelled, neutral and
unexpectedly skipped results. On pull requests and merge groups only the privileged main audit is
expected to skip; on main events only the pull-request settings report skips.
The PR settings report remains advisory about fleet drift; this gate requires
that its reporting job completes, not that all live settings already comply.
Adding a verification job requires extending the gate contract and its tests.

The gate passed on PR #97 and on merged revision
`49f76c37a3d53791741bcfd5d5ba19d8e4a3ea69`. Check run `132733447408`
reported success from GitHub Actions App ID `15368`. The pilot contract below remains unchanged; the queue parameters are now repeated
for every canonical inventory entry in the checked-in policy. The full required-check
map, including the robot, reports-action and Gazebo gates, lives in
`config/github/repository-policy.json`.

```json
"required_checks_by_repository": {
  ".github": {
    "required_status_checks": [
      { "context": "Repository verification gate", "integration_id": 15368 }
    ],
    "strict_required_status_checks_policy": false,
    "do_not_enforce_on_create": false
  }
},
"merge_queue_by_repository": {
  ".github": {
    "check_response_timeout_minutes": 60,
    "grouping_strategy": "ALLGREEN",
    "max_entries_to_build": 5,
    "max_entries_to_merge": 5,
    "merge_method": "MERGE",
    "min_entries_to_merge": 0,
    "min_entries_to_merge_wait_minutes": 0
  }
}
```

The GitHub Actions integration ID `15368` was observed on this repository's live
check runs on 2026-11-15. Reconfirm the exact context and producer on the candidate
PR before adoption. App binding restricts the producer, not the workflow file;
it does not prevent a contributor from proposing workflow changes. Review the
workflow and policy together. A required context is not proof of robot capability.

The resolver adds missing checks, retains extra existing checks and stronger
review rules, and tightens an any-source context to the approved integration.
A conflicting non-null integration, duplicate context, unknown parameter or
unreadable required-check state blocks that repository's ruleset action. When a
merge queue is enrolled for the same repository, required checks must set
`strict_required_status_checks_policy` to `false` because the queue updates the
branch against latest default and re-runs the required checks there; the two
settings are incompatible. Repositories without a merge queue still require
strict up-to-date protection. Creation enforcement cannot be removed. Other
repositories continue independently. Full ruleset pagination,
source/policy/implementation binding, preview revalidation and strict readback
remain required. The strict audit uses this same resolver.

With this enrollment, use `task github:settings:reconcile -- --dry-run`
for preview. The legacy full-policy apply/preview CLI and legacy apply flags
refuse enrolled policies so they cannot silently ignore these protections;
HTTPS-only operations remain separate. Read-only audit commands still work.

For any selected required contract, verify its actual PR and `merge_group`
workflow, check producer and queue SHA before application. Keep expected skips,
robot capability verdicts and publishing side effects explicit. Rivet coordinates
repository-local prerequisites; informational checks need not be promoted or awaited.
`robot-capability-specs` tracks separate required-check adoption in
[issue 44](https://github.com/Living-Proof-Labs/robot-capability-specs/issues/44).
This fleet queue change does not select that check or complete that issue.

A policy merge alone is not a live apply. Follow the [fleet rollout boundary](fleet-queue-rollout.md)
and review a fresh trusted-main all-inventory bound plan before dispatching
apply (`apply=true`) from `main`. `repository-administration` is restricted to
`main` and has no required reviewers. The `.github` `main` branch requires 0
approving reviews (ruleset 26190028). The protection is the merge queue and the
required `Repository verification gate` check, plus that main-only branch rule.
Anyone who can dispatch the workflow on `main` can run apply.
No old pilot plan is reusable; no new credentials or grants are needed.

GitHub's [required-check troubleshooting](https://docs.github.com/pull-requests/collaborating-with-pull-requests/collaborating-on-repositories-with-code-quality-features/troubleshooting-required-status-checks)
explains skipped-job semantics and expected-source binding. A green skipped job
alone is insufficient evidence, which is why the aggregate validates results.


### Fleet enrollment preview boundary

Verified fleet apply added 19 queue rules, with `.github` unchanged and no new
required checks. Strict readback found all 20 compliant with zero remaining
changes or failures. The completed plan is not reusable for another apply.
Existing stronger rules, conditions and bypass
boundaries remain controlled by the unchanged resolver. Hidden bypass values
remain unknown; never substitute an empty list. Any unexpected required contract,
strict-check incompatibility, unreadable evidence or unrelated drift must be
resolved and disclosed in the fresh preview before apply. See [fleet rollout](fleet-queue-rollout.md).

### Read-only classic branch protection evidence

For fleet queue rollout ([#98](https://github.com/Living-Proof-Labs/.github/issues/98)),
run **Collect classic branch protection evidence** only after its reviewed workflow
has merged to trusted `main`. It uses the existing `repository-administration`
environment, which is restricted to `main` and has no required reviewers, and
narrows the existing settings App token to Administration
read. It has no apply input or mutation step and uses no pull-request secrets.

Download `classic-protection-evidence/report.json` from that run. It records the
source revision, canonical inventory digest, timestamps, default branches, classic required contexts, producer App IDs (null means any
producer), and strictness. Every canonical entry must be present and `complete`
must be true. Explicit `Branch not protected` 404 after successful identity reads
means no classic protection; generic 404, denied reads, malformed evidence and a
changed default branch remain unverified and fail the job while retaining partial
evidence. An unreadable repository is never counted as clean.

This snapshot does not certify queue readiness or replace inherited ruleset reads.
Reconcile actual required contracts with queue-SHA workflow evidence; informational
checks do not become mandatory. Collect fresh evidence alongside the
full-inventory bound preview and review every proposed action before any apply.
`repository-administration` is restricted to `main` and has no required reviewers.
Neither an artifact nor a green collection run
authorizes settings changes. Do not reuse superseded previews.

## Python publication environments

The checked-in `pypi_environments` subset in
`config/github/repository-policy.json` declares the active distributable Python
package repositories from the canonical inventory, including those configured
manually. Reporter, Results, GitHub Actions Results, Robot, and Sim each have a
distributable `pyproject.toml` on `main`. The activation reconcile of
[`config/github/pypi-activation.json`](../config/github/pypi-activation.json) at
[`d43fb91`](https://github.com/Living-Proof-Labs/.github/commit/d43fb9151a7ffe7d7d5ed1ddb1fe7d29d28d7381)
([run 47979740254](https://github.com/Living-Proof-Labs/.github/actions/runs/47979740254))
matched the existing main-only `pypi` environments for Reporter, Results, and
GitHub Actions Results, and created the same main-only `pypi` environment for
Robot and Sim: custom branch policies, the `main` branch only, and no tag rules. Action-only
repositories are not publishers. This policy manages only the GitHub deployment
environment named `pypi`: selected deployment branches, exactly the `main`
**branch**, and no tag policies (including a tag named `main`). It does not
register a PyPI project, configure a trusted publisher, publish a package, or
change a release workflow.

The required pull-request settings report includes the read-only PyPI plan.
Unreadable, partial or unsafe plans fail that check; safe creation drift is shown
for review without writing. After a normal protected merge changes the declared
PyPI package set or its inventory membership, `reconcile-pypi.yml` automatically
reconciles only that scope. Unrelated main pushes and unrelated policy fields do
not activate it. A reviewed change to the versioned
`config/github/pypi-activation.json` marker can explicitly activate a bounded
scope, including already-declared repositories. It permits only restrictive
creation or adding main to a restrictive empty environment. Marker entries bind
exact repository names and numeric IDs; any same-name replacement stops the
whole batch before writes. Entries outside the marker's scope are not rediscovered or claimed freshly verified. The unchanged marker does
not retrigger later unrelated pushes, and no duplicate manual apply follows it.
The reconciliation does not wait for the strict live-settings audit, which would
otherwise fail on the very missing environments being reconciled.

Verify calls the scoped reusable workflow on main pushes; the selector returns an
explicit activation, policy-diff or none decision from exact Git objects before
any App token is obtained. The controller independently rebinds that decision to
the committed marker and event. Missing/empty selection and arbitrary subsets
cannot become all-enrolled scope. Manual repair has its own validated event and
source identity.

The serialized job uses exact protected main source and one
bounded live plan; it requires no second preview receipt. An old queued run stops
if protected main has moved before application.

Manual dispatch of that workflow remains available for repair (`apply: true`)
or read-only preview (the default). Local read-only inspection is
`task github:settings:reconcile -- --pypi-only --dry-run`.
The generic settings workflow retains its same-run saved-plan binding
(`--expected-plan`) and runs `scope=all` automatically on protected `main`
pushes touching `config/github/**` or
`.github/workflows/apply-repository-settings.yml` (where PyPI drift remains
report-only; `reconcile-pypi.yml` owns PyPI environment writes). Legacy PyPI
saved-plan invocation is still supported for existing repair receipts; it is not
the normal path.

Environment reads use the App token the reconcile or apply job already holds,
on GET requests only, after verifying active public repository identity and default branch
`main`. Redirects are refused; environment policy data must fit one complete bounded page. A denied,
missing endpoint, private repository, rate limit or unavailable response is never
interpreted as an absent environment. Only a successful complete paginated environment list can establish absence.
Individual environment 404, denied, partial, rate-limited or unavailable responses
never establish absence. The matching list entry supplies environment details,
avoiding a redundant individual GET. This avoids adding Actions-read permission to the Settings
App; environment and branch-policy writes reuse its existing Administration-write
permission, as documented by GitHub for [environments](https://docs.github.com/en/rest/deployments/environments) and [deployment branch policies](https://docs.github.com/en/rest/deployments/branch-policies). No App manifest, permission, credential or secret changes are needed.

Creation selects restrictive custom branch policies before adding `main`.
The initial rollout refuses unexpected existing branch/tag grants rather than
deleting them. A verifiably restrictive empty custom policy may resume on a fresh
plan by adding `main`,
then verifies exact selection and typed branch policy after each write. Repeated
application is a no-op. Other environments and secrets are never addressed.
Existing environments are never PUT or recreated: wait timers, reviewers,
self-review, bypass settings and other protections are untouched. A wrong selection
mode is reported as drift but blocks application because reconstructing the whole
environment cannot prove preservation of every non-managed protection. Resolve it
through an explicitly reviewed owner correction and a fresh preview. Partial
failure stops this environment's writes without automatic retries or rollback.

Use the existing settings concurrency lock and avoid concurrent manual edits.
GitHub's environment API has no atomic compare-and-create/update precondition;
fresh read-before-write and readback detect observed changes but cannot eliminate
a concurrent writer between requests. No real settings application is part of
this development verification.

Enrollment evidence is recorded below. Each row links to that repository's
distributable package manifest at the inspected source commit.

| Repository | Manifest | Source commit |
| --- | --- | --- |
| livingproof | `pyproject.toml` | [bf21d0d](https://github.com/Living-Proof-Labs/livingproof/blob/bf21d0db95f099383738fd151dfc6ddac5c97760/pyproject.toml) |
| livingproof-booster-t1 | `pyproject.toml` | [31901f3](https://github.com/Living-Proof-Labs/livingproof-booster-t1/blob/31901f39ca3628a5f237473ac383335ec724654e/pyproject.toml) |
| livingproof-common | `pyproject.toml` | [4ee7bf0](https://github.com/Living-Proof-Labs/livingproof-common/blob/4ee7bf099698bb5f8f5f0d6e0d0d020c1d7927c0/pyproject.toml) |
| livingproof-evaluator | `pyproject.toml` | [1419275](https://github.com/Living-Proof-Labs/livingproof-evaluator/blob/1419275ff3c9d2dd12b30d7277b3f91cd8426803/pyproject.toml) |
| livingproof-evaluator-health | `pyproject.toml` | [a03164f](https://github.com/Living-Proof-Labs/livingproof-evaluator-health/blob/a03164f865e5e170c925dbd2c4c82d7e57536d45/pyproject.toml) |
| livingproof-evaluator-run | `pyproject.toml` | [bde2cf3](https://github.com/Living-Proof-Labs/livingproof-evaluator-run/blob/bde2cf386125fe2c6ee0d4097d66ccd0374f8b31/pyproject.toml) |
| livingproof-evaluator-scenario | `pyproject.toml` | [29b5707](https://github.com/Living-Proof-Labs/livingproof-evaluator-scenario/blob/29b57075c417b4fcda893442b7596308083778a7/pyproject.toml) |
| livingproof-health | `pyproject.toml` | [43a3302](https://github.com/Living-Proof-Labs/livingproof-health/blob/43a33022b0370a8bc0ffb27ae62b9088ec8eca02/pyproject.toml) |
| livingproof-reporter | `pyproject.toml` | [7aed19d](https://github.com/Living-Proof-Labs/livingproof-reporter/blob/7aed19d05ac9bb5b7aa94c595e42146dae6d6601/pyproject.toml) |
| livingproof-results | `pyproject.toml` | [d46d8b9](https://github.com/Living-Proof-Labs/livingproof-results/blob/d46d8b9a380101befde28193409395a79501a781/pyproject.toml) |
| livingproof-results-github-actions | `pyproject.toml` | [83cdb47](https://github.com/Living-Proof-Labs/livingproof-results-github-actions/blob/83cdb4701bfb94bc41e4e4430277363e6fab4efc/pyproject.toml) |
| livingproof-robot | `pyproject.toml` | [a63e11b](https://github.com/Living-Proof-Labs/livingproof-robot/blob/a63e11bbf951bddb35458f64fecbf46616671a9c/pyproject.toml) |
| livingproof-sim | `pyproject.toml` | [5bb0a7e](https://github.com/Living-Proof-Labs/livingproof-sim/blob/5bb0a7e9adc6d915ce36228881da9aff591c6a13/pyproject.toml) |
| livingproof-sim-gazebo | `pyproject.toml` | [660e20c](https://github.com/Living-Proof-Labs/livingproof-sim-gazebo/blob/660e20c38cffc6be79b58fee08d5da7cd04181fb/pyproject.toml) |
| livingproof-sim-mujoco | `pyproject.toml` | [8015fe4](https://github.com/Living-Proof-Labs/livingproof-sim-mujoco/blob/8015fe4f9ff56bea69e32a4cfaaa4f363b71c654/pyproject.toml) |
| livingproof-unitree-g1 | `pyproject.toml` | [b018ac0](https://github.com/Living-Proof-Labs/livingproof-unitree-g1/blob/b018ac0d8d48a8db1091964b230baef111d9e800/pyproject.toml) |
| livingproof-unitree-go1 | `pyproject.toml` | [85723a9](https://github.com/Living-Proof-Labs/livingproof-unitree-go1/blob/85723a949aae3b7d4186f147e94e9421075a0f62/pyproject.toml) |
| livingproof-verifier | `pyproject.toml` | [166c939](https://github.com/Living-Proof-Labs/livingproof-verifier/blob/166c939cf0c98991f1eeda9fc96e7cadfd971973/pyproject.toml) |
| robot-capability-specs | `python/pyproject.toml` | [c4aa18f](https://github.com/Living-Proof-Labs/robot-capability-specs/blob/c4aa18f561c7b1f4ee4c325ebf0b0ebc6987fa4a/python/pyproject.toml) |

Worlds and the organization manual publisher use `tool.uv.package = false` for
non-package tooling. Verification Reports Action's build target contains only
internal mock evaluator fixtures at version 0.0.0, also with `package = false`;
it is not an operator Python distribution. The remaining inventoried repositories
(`.github`, Collaboration Guidelines and Website) have no distributable Python
manifest in the inspected trees. They are deliberately excluded. Revisit this
explicit subset in a reviewed policy change when product packaging changes.

### Public read budgets and protected reconciliation

Each main reconciliation verifies its workflow identity, exact revision, main
protection and current main SHA before discovery, before the batch, and before
every actual mutation, including one following a stabilization wait.
Repository identity reads use the existing App. Protected-main branch
reads use the workflow token with its existing contents-read permission, not a
new Settings App grant. That separate client is read-only. Environment reads,
including the rate-limit budget check, use the same App token as the job's other
GitHub calls. No new permission, credential, or Actions-read grant is added. The job first reserves
two calls per scoped package plus four reserve calls for bounded discovery
(for example, 8 calls for two entries). After that one discovery,
it checks the remaining budget for exactly the needed changed-entry readbacks
plus two extra GETs per planned mutation (one complete recheck). Additional list pages
consume quota; insufficient remaining budget stops before any mutation.

Compliant entries are skipped and their discovery evidence is retained. Changed
entries receive complete targeted environment and typed branch-list readbacks
after each actual PUT or POST. Those verified observations become the final
per-repository receipt; no mandatory second full discovery follows. Each receipt
is point-in-time evidence, not an assertion against subsequent outside changes.
On the exact managed push, the ordinary strict job waits for this same-workflow
reconciliation and downloads its exact-commit receipt. It validates source,
selection, repository IDs and complete successful entries, then performs all
non-PyPI audits without another public PyPI scan. Verified entries are reported as matches; those outside activation are
explicit skipped cases, not newly passing claims. A missing, failed or mismatched receipt fails closed.
The release gate requires both reconciliation and the remaining strict audit.
Unrelated pushes, schedules and manual audits retain the independent full PyPI
drift audit. No gate waits on a prior strict audit that the missing environments would fail.

With single-page discovery:

| Initial state | Public discovery | Changed-entry reads | Extra GET reserve | Actual public GETs including two rate checks | Writes |
| --- | ---: | ---: | ---: | ---: | ---: |
| Three-target scope, all absent | 3 | 12 | 12 | 17 | 6 |
| Six-target scope, all absent | 6 | 24 | 24 | 32 | 12 |
| 7 correct, 8 absent (refused: budget exceeds 60) | 22 | 32 | 32 | 56 | 16 |
| 12 correct, 3 absent (all-enrolled repair) | 27 | 12 | 12 | 41 | 6 |
| 15 correct | 30 | 0 | 0 | 32 | 0 |

The operation-scaled reserve is not spent unless needed. Three absent targets
use at most 29 public requests including rate checks; six use at most 56. Authenticated metadata additionally
uses one repository identity read per scoped package, two initial protected-main
reads, and one protected-main read before each actual mutation. The six-absent
activation therefore uses 6 metadata reads and 14 protected-main reads. Prior PR or unrelated
traffic can consume the same public quota: no runner/IP reset is assumed. Missing
budget, malformed/partial state and any unexpected grant or protection stop safely.

Only the complete canonical pre-write state may receive GET-only stabilization:
one 65-second wait per actual mutation, reserved from the complete plan.
A mutation cannot borrow another mutation’s allowance. Three absent targets
allow at most 390 seconds of stabilization waits (six mutations); six allow
780 seconds. The existing 20-minute job timeout bounds total wall time,
including network calls. Persistent prior state after that single recheck fails closed. No-cache requests ask for revalidation but do not guarantee
origin consistency. Unexpected identity, reviewer/role, timer, bypass, selection
or branch/tag changes fail immediately. Mutation replay, deletion of unexpected
grants and resetting environments are never supported. A restrictive empty
creation may resume in a fresh trusted reconciliation after an interrupted run.
Do not run a parallel manual writer; GitHub provides no atomic environment
compare-and-create guarantee.
