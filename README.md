# Living Proof Labs

Helping robots help humans through clear capability requirements, inspectable
evidence, and understandable reports.

- **Start here:** Visit the [welcome page](profile/README.md).
- **Working on verification?** Read the [verification architecture](docs/architecture/verification-architecture.md).
- **Editing the documentation site?** The organization pages published at
  [docs.livingprooflabs.com](https://docs.livingprooflabs.com/) are authored in
  [`docs/`](docs/site.json); see [organization documentation](#organization-documentation).
- **Operating this organization?** Use the quick start below, then the
  [repository operations guide](docs/repository-operations.md).
- **Pinning this repository?** Read what a [release](RELEASING.md) identifies
  and what publishing it does not do.

## Organization operations

This repository owns the organization inventory, desired repository settings,
and every settings audit and apply tool. Review policy and implementation changes
together here; no settings source is downloaded from collaboration-guidelines.

### Quick start

| Goal | Command | Result |
| --- | --- | --- |
| List available operations | `task` | Shows organization tasks |
| Bootstrap a Debian host | `task setup` | Installs pinned Node under `.tools/` |
| Validate this checkout | `bash tools/task.sh verify` | Checks inventory and tests |
| Inspect settings drift | `task github:settings:report` | Read-only report; does not fail for existing drift |
| Enforce settings policy | `task github:settings:check` | Read-only audit that fails for drift or unverified state |
| Preview the local policy | `task github:settings:reconcile -- --dry-run` | Plans every canonical inventory repository; no writes |
| Apply reviewed policy | Repository-settings workflow on `main` | Bound preview (`apply=false`), then apply (`apply=true`); both start from `main` with no required reviewers |

If Task or Node 24 is not installed on a Debian host, install Task 3.54.0 and run `bash tools/setup.sh` once, then use
`task <task>` (or `bash tools/task.sh <task>`). The local setup uses no `sudo`, does not modify
shell profiles, and keeps Node in this checkout. Codespaces and devcontainers use the shared
`browser-development` image (`.devcontainer/devcontainer.json`), which already provides Task and Node 24.

## Set up Pages only

For documentation rollout, use `task github:pages:setup -- --help`. This separate
command requires one named repository in the canonical inventory and a reviewed
saved preview. It refuses `unitree-foxglove-sdk`, archived, disabled, private, or
unverified repositories. The normal workflow reconciles the full inventory, including general settings
and Pages with HTTPS; use the scoped command for a Pages-only request.

After `task setup`, with an existing authorized `GH_TOKEN` in the environment:

```sh
task github:pages:setup -- --repo livingproof-evaluator --dry-run --plan-output pages-plan.json
# Review pages-plan.json before the separately authorized apply:
task github:pages:setup -- --repo livingproof-evaluator --apply --expected-plan pages-plan.json
```

The command creates a confirmed-missing site or changes its build type to
Actions (`workflow`), then reuses the HTTPS-only controller and its policy
exemptions. It never sends a custom domain or source field. The write guard
allows only the selected repository's Pages endpoint and a single
`build_type: workflow` or `https_enforced: true` field. It cannot change general
preferences, release immutability, rulesets, credentials, or permissions.
Existing token access must already permit the requested Pages operation; this
command does not provision access or change the settings workflow.

The saved plan binds repository identity, Pages configuration (including custom
domain and source), the local policy, and inventory. Any mismatch prevents
writes. State is read again immediately before each write, and setup and HTTPS
are verified afterward. GitHub's Pages API does not provide an atomic
compare-and-swap here: concurrent external changes in the final read/write
interval cannot be prevented. A failed or partial operation is not rolled back;
inspect the reported failure and review a fresh preview before retrying.
Certificate provisioning can require a later retry. The plan is a review
precondition, not a credential or authorization grant.

This command configures Pages only. Each repository still needs its reviewed
documentation workflow deployed and its live site verified separately. It does
not dispatch workflows, merge changes, or claim a successful content deployment.

## Apply repository policy

The local desired policy is
[`config/github/repository-policy.json`](config/github/repository-policy.json).
It configures live merge queues for every canonical repository, while retaining only
`.github`’s App-bound `Repository verification gate` as a selected required check.
Informational checks remain informational. Fleet apply and strict readback
verified all 20 repositories. See the
[fleet queue rollout](docs/fleet-queue-rollout.md).

Use the canonical inventory controller for a read-only preview:

```bash
task github:settings:reconcile -- --dry-run
```

This requires the existing authorized settings credential through `GH_TOKEN`.
Do not create or broaden credentials for this proposal. Missing or unreadable
state is reported explicitly; it is not interpreted as compliance or absence.
The preview follows the full inventory, so inspect any unrelated drift rather
than assuming every proposed action is authorized by the enrollment change.

The [repository operations guide](docs/repository-operations.md) documents trusted
main execution, saved-plan binding, and the `repository-administration`
environment (restricted to `main`, with no required reviewers), plus partial
failures and final strict readback. Preview (`apply=false`) and apply
(`apply=true`) both start from `main` without an environment reviewer. A source
merge never applies settings. Manual observations remain distinct from API-backed checks.

Legacy `scripts/apply-repo-policy --dry-run` / `--apply` and legacy apply flags
refuse this enrolled policy because they cannot honor the complete protection
contract. Separate HTTPS-only functionality remains available; this enrollment
does not change Pages, HTTPS exemptions, credentials or App permissions.

## Repository directory

[`config/github/repositories.json`](config/github/repositories.json) is the
sole inventory of Living Proof Labs repositories. Register a project there by
pull request, then run the validation command above.
[`config/github/agents.json`](config/github/agents.json) is the directory of
agents that have GitHub Apps. It names Rivet, Cody, and Vera, with each role,
GitHub identity, and App manifest path. An agent without an App is not listed.

Useful references:

- [Local repository policy](config/github/repository-policy.json)
- [Manual UI-setting evidence](config/github/manual-settings-evidence.json)
- [Repository operations guide](docs/repository-operations.md)
- [Manual GitHub App setup](docs/github-app-bootstrap.md)
- [Bot GitHub Apps owner guide](docs/GITHUB-APPS.md)
- [Agent directory](config/github/agents.json)

## Organization documentation

This repository is the single authored source for the organization overview,
vision, architecture and directory published at
[docs.livingprooflabs.com](https://docs.livingprooflabs.com/).
[`docs/site.json`](docs/site.json) lists the published pages, their navigation
order and redirects, including the
[Bot GitHub Apps owner guide](docs/GITHUB-APPS.md).
[`docs/directory.json`](docs/directory.json) describes the
manual and project tables and may name only repositories in the inventory above.
The [root site repository](https://github.com/Living-Proof-Labs/living-proof-labs.github.io)
is the publisher: it builds one pinned commit of this repository and owns the
theme, search, redirect pages and deployment. It keeps no editable copy.

Run `task docs:check` (also part of `task verify`) for missing pages, broken local
links or fragments, unknown directory entries and unsupported Mermaid. The CI job `docs-preview`
also builds this checkout with the publisher at the commit pinned in
`.github/workflows/verify.yml` and runs its link, redirect, navigation, search and
browser checks offline; the preview is uploaded as a review artifact and, for
same-repository pull requests whose `Verify group directory` run succeeds,
published live at `https://docs.livingprooflabs.com/.github/pr/<number>/` (index
at `https://docs.livingprooflabs.com/.github/pr/`) by
`.github/workflows/docs-previews.yml`. Closing or merging a pull request runs
`.github/workflows/docs-preview-cleanup.yml` to refresh the site and drop that
preview. The root `https://docs.livingprooflabs.com/.github/` redirects to the
canonical published organization docs site. That publisher build copies declared
Markdown pages only, so the preview job then copies `docs/media/` into the built
site before those checks. Production does not use that preview step. After a
change merges here, the publisher repins `content.lock.json` in its own reviewed
pull request and has to copy `docs/media/` in its build before the recording is
served from the published site. Publication remains separately authorized.

## Read, verify, and apply

| Operation | Where it runs | Behavior |
| --- | --- | --- |
| Pull-request report | Pull requests | Informational and secret-free; it never changes settings |
| Strict audit | Trusted `main`, manual dispatch, and daily schedule | Fails for observable drift, access errors, or unverified required state |
| Apply repository settings | Protected `main` push (`config/github/**` or workflow file) and manual dispatch | Previews every registered repository, applies its saved plan (`scope=all` on push, leaving PyPI environment writes to `reconcile-pypi.yml`; `apply=false`/`true` on manual dispatch), and reads back; all jobs start from `main` with no required reviewers |

Audits never auto-remediate drift. The apply workflow always previews first.
Merging a change under `config/github/**` or to
`.github/workflows/apply-repository-settings.yml` onto protected `main` runs
preview, apply (`scope=all`), and readback automatically; manual dispatch
remains available with `apply=false` (preview only) or `apply=true` (apply).
Both start from `main`, and `repository-administration` has no required reviewers. Both use the complete
checked-in inventory. The archived `unitree-foxglove-sdk` repository is outside
the active settings inventory and remains available as a historical reference.

Use `task github:settings:reconcile -- --dry-run --plan-output artifacts/settings-plan.json`
to inspect the exact changes. After review, use the same task with
`--apply --expected-plan artifacts/settings-plan.json`. The normal workflow saves
and transfers this plan automatically within one run, pinned to its source commit.
It binds inventory, implementation bytes, policy, repository identity and observed
writable state. Ruleset actions have their own exact saved-plan check; newly
visible ruleset details cannot authorize an unreviewed protection change. Changed configuration refuses the whole apply; changed repository state
blocks that repository while the rest continue. Every write has a fresh state
check and readback. Already compliant repositories receive no writes.

General preferences, sponsorships, known immutable-release state and Pages setup
with HTTPS are reconciled. Exceptions must be reviewed in the local policy
manifest with a repository and nonempty reason; unknown or duplicate repository
exceptions fail before requests. The existing `website` Cloudflare exemption
leaves HTTPS unmanaged; it never disables it. Required missing Pages is drift;
unreadable state and certificate-not-ready remain unresolved. Unknown immutable
state (including 404) never authorizes a write. An unreadable component remains
reported while other independently verified components can converge.

Rulesets are reconciled as a **minimum protection baseline**, not an exact
replacement. Missing named repository rulesets are created. Updates preserve
extra rules and unknown parameters, retain higher review counts and stricter
review flags, intersect allowed merge methods, retain existing branch coverage,
and activate enforcement. Every security-sensitive action is disclosed in the
saved plan and must match fresh evidence before apply. Apply starts from `main`;
`repository-administration` is limited to `main` and has no required reviewers. No ruleset
is deleted and inherited rulesets are never edited.

Existing bypass actors, excluded branches, unknown ownership, incomplete
protection fields and incompatible merge methods remain unresolved rather than
silently weakening protection or erasing a possible exception. GitHub requires
write-level ruleset access to disclose bypass actors even for a read. Missing
bypass data is unverified, not evidence that bypass actors exist. The supported repository
exception schema is **HTTPS exemptions only**, with `repo` and `reason` in the
local policy. Generic repository overrides are not implemented. Manual-only
settings remain explicitly unverified by this controller; dated legacy audit
evidence is not a fresh measurement. The strict main/scheduled audit uses the
same non-weakening ruleset resolver, so preserved stronger protections pass
both paths; other audit comparisons and manual evidence remain intact.

Every inventory member has JSON and JUnit outcomes plus a job-summary table.
Partial failures do not roll back successful writes or hide later repositories;
apply exits unsuccessfully and requires a fresh preview to retry. Every apply
attempt is followed by another complete read-only audit, with artifacts retained
14 days. Preview uses a short-lived Administration write / Pages read token behind
the `repository-administration` environment. That environment is restricted to
`main` and has no required reviewers. Preview (`apply=false`) and apply
(`apply=true`) both start from `main` without an environment reviewer. The
`.github` `main` branch requires 0 approving reviews (ruleset 26190028,
`required_approving_review_count` 0). The protection is the merge queue and the
required `Repository verification gate` check, plus that main-only branch rule.
Anyone who can dispatch the workflow on `main` can run apply. The planner
disables REST writes and GraphQL mutations; the token itself technically permits
administration writes. Dispatching preview does not apply settings. Inaccessible
fields still remain unresolved. Review the disclosed verified subset and the
unresolved entries in the preview artifact.
GitHub offers no atomic compare-and-swap for these endpoints, so an external
change in the final read/write interval remains possible. Workflow concurrency
serializes this workflow only. No content deployment or live-manual verification
is implied by Pages setup.

`task github:settings:scenarios` runs the mocked safety scenarios and writes
`artifacts/settings-scenarios.xml`; CI publishes individual results. This work
supersedes the ordinary workflow orchestration proposed in draft #68; that draft
must be reconciled before any later merge. The dedicated Pages command from #71
and legacy CLI remain available, but the normal workflow no longer calls the
legacy unbound apply path.

The audit credential is available only to trusted-main workflows. Never expose
the App key to pull-request, fork, or local shell-profile code. The
[GitHub App guide](docs/github-app-bootstrap.md) covers the selected-repository
installation and the `repository-audit` / `repository-administration`
environment split.

## Bot GitHub Apps

Living Proof Labs uses one private GitHub App for each bot. The manifests
live in [`config/github/apps/`](config/github/apps/). Repository-settings
examples live separately in [`config/github/app-reference-manifests/`](config/github/app-reference-manifests/)
and are not registration targets. The
[owner guide](docs/GITHUB-APPS.md) is the procedure for registering each App,
installing it, and storing the private key. The
[agent directory](config/github/agents.json) lists the agents that have
GitHub Apps, with each role, identity, and manifest path.

| Bot | Manifest | Role |
| --- | --- | --- |
| Rivet | [`rivet.manifest.json`](config/github/apps/rivet.manifest.json) | Head of Engineering and Delivery |
| Cody | [`cody.manifest.json`](config/github/apps/cody.manifest.json) | Software engineer |
| Vera | [`vera.manifest.json`](config/github/apps/vera.manifest.json) | Verification |
| Art | [`art.manifest.json`](config/github/apps/art.manifest.json) | Style and product guidance |

Use the [repeatable discovery and owner handoff](docs/GITHUB-APPS.md#repeatable-bootstrap-and-discovery)
before registering anything. Both bootstrap and audit automatically enroll all
manifest files; adding a manifest needs no second App list.

Register an App with the organization manifest flow already supported here
(`task github:apps:form:help`, then the callback and exchange helpers).
Webhooks are off. Engineering Apps do not request Administration. Rivet's
permissions and installation scope are recorded in
[`app-access.json`](config/github/app-access.json), with reasons for each grant.
The dedicated repository-settings credential remains separate.

`task github:apps:audit` checks registration and installation permissions without
changing access. It fails on drift or unavailable evidence. See the
[access audit and limits](docs/GITHUB-APPS.md#audit-existing-app-access).

### Mint an installation token

`scripts/app-token <bot>` reads the App id and the RSA private key from the
environment, signs a short-lived JSON Web Token, finds the App installation
on Living-Proof-Labs, and exchanges it for an installation token. The token
is the only text on standard output.

```bash
scripts/app-token rivet >/dev/null && printf 'Rivet authentication OK\n'
```

| Bot | App id | Private key | Installation id (optional) |
| --- | --- | --- | --- |
| rivet | `RIVET_GITHUB_APP_ID` | `RIVET_GITHUB_APP_PRIVATE_KEY` | `RIVET_GITHUB_APP_INSTALLATION_ID` |
| cody | `CODY_GITHUB_APP_ID` | `CODY_GITHUB_APP_PRIVATE_KEY` | `CODY_GITHUB_APP_INSTALLATION_ID` |
| vera | `VERA_GITHUB_APP_ID` | `VERA_GITHUB_APP_PRIVATE_KEY` | `VERA_GITHUB_APP_INSTALLATION_ID` |

Put the PEM text in the private-key variable. A file path is rejected. A
value stored with literal `\n` sequences is accepted. When the installation
id is unset, the command looks up
`GET /orgs/Living-Proof-Labs/installation`. `GITHUB_APP_ORG` selects a
different organization login. Errors go to standard error and omit the key,
the signed JSON Web Token, and the installation token. Both secrets stay in
memory. `task github:app-token:help` prints the same usage text.

Creating each App from its manifest, installing it on the organization, and
storing the private key are owner steps. This public repository holds no
secrets.


Required-check enforcement is staged separately from the settings baseline.
See [required-check adoption](docs/repository-operations.md#required-checks-capability-and-staged-adoption)
for the repository-specific policy contract and complete verification gate.
Desired queues cover the canonical inventory; selected required checks remain
`.github`-only. Fleet queues are live and verified; this does not establish fleet
test enforcement. See the [delivery and historical candidate ledger](docs/required-check-rollout.md).
