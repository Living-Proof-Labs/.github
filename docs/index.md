<!-- SPDX-License-Identifier: Apache-2.0 -->

# Prove what your robot can do, every software version.

<a id="living-proof-labs-documentation"></a>

<div class="lead" markdown>
Open tools for robotics teams to write capability requirements as user stories,
run them repeatably, and get a traceable report, not an unexplained score.
</div>

<div class="hero-actions" markdown>
[Try the quickstart](quickstart.md){ .md-button .md-button--primary }
[Browse the project directory](#published-manuals){ .md-button }
[Talk to us about a design partnership](https://www.linkedin.com/company/living-proof-labs/){ .hero-tertiary }
</div>

## The problem

Your robot passed yesterday. After today's software update, does it still pause
when asked? Under which conditions? And can you show why? A single score cannot
answer that. You need the requirement, the run and the evidence behind each
result, kept together for every software version.

## How it works

<div class="how-steps" markdown>
<div markdown>
### 1. Write the story
State a capability as a user story with conditions and acceptance criteria.
[Robot capability specifications](https://docs.livingprooflabs.com/robot-capability-specs/)
</div>
<div markdown>
### 2. Run it
Run the scenario repeatably in simulation and keep the evidence.
[Living Proof Verifier](https://github.com/Living-Proof-Labs/livingproof-verifier)
</div>
<div markdown>
### 3. Assess the evidence
The verifier checks each requirement against the evidence and writes
the grade under an explicit, versioned policy. The reporter renders those stored
results.
[Living Proof Reporter](https://github.com/Living-Proof-Labs/livingproof-reporter)
</div>
<div markdown>
### 4. Read the report
See what passed, what did not, and why, traced back to the evidence.
[How to read a report](reading-reports.md)
</div>
</div>

One recorded comparison shows that loop on a single date: the same hallway, two controllers, measured together. The caption dates the recording.

<figure style="margin:1.25rem 0 1.5rem;max-width:100%;padding:0.9rem 1rem;border:1px solid var(--md-default-fg-color--lightest);border-radius:0.6rem">
  <video
    controls
    playsinline
    preload="metadata"
    poster="media/g1-comparison-poster.jpg"
    width="1280"
    height="720"
    style="display:block;width:100%;max-width:100%;height:auto;background:#0b1120;border-radius:0.6rem"
    aria-describedby="g1-comparison-caption"
  >
    <source src="media/g1-comparison.mp4" type="video/mp4" />
    <track kind="captions" src="media/g1-comparison.en.vtt" srclang="en" label="English" default />
    <a href="media/g1-comparison.mp4">Download the comparison video (MP4)</a>
  </video>
  <figcaption id="g1-comparison-caption" style="margin:0.75rem 0 0">
    Snapshot recorded 1 Nov 2026, spec v1.5.0.
  </figcaption>
  <p id="g1-comparison-limit" style="margin:0.75rem 0 0">
    Historical recording: the Booster T1 pane in the segment from 00:47 to 00:56 is an open checkerboard scene, not the hallway shown in the Unitree G1 comparison. That segment does not establish equivalent test conditions or comparable results across the robots shown there.
  </p>
</figure>

[Walk through the full loop](vision.md#from-a-requirement-to-the-next-improvement)
and [learn what a grade does—and does not—mean](vision.md#evaluation-is-not-diagnosis).

## Plug in each part

Living Proof Verification™ keeps four parts separate, so you can change one
without rewriting the others: the **scenario** you ask the robot to do, the
**evaluators** that check it, the **simulator** it runs in, and the **robot**
under test.

<div class="how-steps" markdown>
<div markdown>
### Scenarios
What the robot is asked to do in a world: walk a hallway, turn a corner, or
return the way it came. Scenarios are versioned with their world, so the same
request can run again on the next software version.
[Test worlds](https://docs.livingprooflabs.com/livingproof-worlds/)
</div>
<div markdown>
### Evaluators
Automated checks that grade each trial from recorded evidence. The scenario
evaluator also has a live mode that can settle a failure, such as a fall, wall
contact or lateral deviation, while the trial is still running, so the trial
can stop early. An MCP review offer for human-assisted review of saved results
is being qualified for the template.
[Scenario evaluator](https://docs.livingprooflabs.com/livingproof-evaluator-scenario/)
</div>
<div markdown>
### Sim
MuJoCo runs the delivered robot verification, and Gazebo runs the same
packaged robot scenarios; both publish scenario reports for those runs. Mock
simulators support inexpensive smoke runs. Scenarios and evaluators read
recorded observations, so the simulator can change without rewriting them.
[MuJoCo](https://docs.livingprooflabs.com/livingproof-sim-mujoco/) · [Gazebo](https://docs.livingprooflabs.com/livingproof-sim-gazebo/)
</div>
<div markdown>
### Robot
Reference robot packages cover the
[Unitree G1](https://docs.livingprooflabs.com/livingproof-unitree-g1/scenarios/),
[Unitree Go1](https://docs.livingprooflabs.com/livingproof-unitree-go1/scenarios/)
and
[Booster T1](https://docs.livingprooflabs.com/livingproof-booster-t1/scenarios/).
Each name opens that robot's published scenario reports.

A customer robot joins through a thin adapter that maps the robot interface to
its model.
[Living Proof Robot](https://docs.livingprooflabs.com/livingproof-robot/)
</div>
</div>

### See a failure explained

The scenario evaluator draws each trial's path over the world. This path map
comes from a published Gazebo run of the Unitree G1 in the
`walk-corner-left` scenario, graded **FAIL**.

<figure style="margin:1.25rem 0 1.5rem;max-width:100%;padding:0.9rem 1rem;border:1px solid var(--md-default-fg-color--lightest);border-radius:0.6rem">
  <img src="media/gazebo-g1-corner-left-path-map.png" alt="Top-down path map of a Gazebo Unitree G1 walk-corner-left trial: the path enters from the left, drifts away from the route at the corner, and ends at a point marked Left bounds (3.58 s) beside the outer wall, short of the exit at the top." width="760" height="520" loading="lazy" style="display:block;width:100%;max-width:760px;height:auto;margin:0 auto;background:#ffffff;border-radius:0.4rem" />
  <figcaption style="margin:0.75rem 0 0">
    Unitree G1, <code>walk-corner-left</code>, <code>hallway-corner@0.3.0</code>, Gazebo. The path stays near the route until the corner (missed check 1), then drifts past the lateral limit of ±0.49 m (missed check 2, 3.42 s) and leaves the hallway bounds at 3.58 s, where the trial ends without reaching the exit.
  </figcaption>
</figure>

### Bring your own robot

Start from the [verification report template](https://github.com/Living-Proof-Labs/verification-report-template),
the same starter the [quickstart](quickstart.md) uses, and add your robot.

The [TurtleBot3 Burger example](https://github.com/Living-Proof-Labs/example-robotis-burger#run-the-demo-with-one-command)
is a customer-style repository generated from the template. Integrating the
ROBOTIS TurtleBot3 Burger took one robot adapter file,
[`src/livingproof_robotis_burger/__init__.py`](https://github.com/Living-Proof-Labs/example-robotis-burger/blob/main/src/livingproof_robotis_burger/__init__.py)
(59 lines), which maps the base velocity command to the two wheel velocities,
plus a 14-line
[`verify.json`](https://github.com/Living-Proof-Labs/example-robotis-burger/blob/main/.github/livingproof/verify.json)
that selects the robot, simulator and world. It runs a simulation-only
MuJoCo hallway drive recorded by the Run Integrity evaluator.

## What you bring, what you get

**You build the robot software. We provide the verification workflow. You get
evidence of what it can do, version after version.**

<div class="how-steps" markdown>
<div markdown>
### You bring
- The software that runs your robot, meaning its controller or policy.
- Your robot model and a thin adapter.
- Your CI compute. Runs on standard CI runners, no GPU needed.
</div>
<div markdown>
### We provide
**Living Proof Verification™**, open-source:

- Capability specs written as user stories.
- Versioned simulation worlds and a runner.
- The verifier, the reporter and a reusable CI workflow.
</div>
<div markdown>
### You get
- A pass or fail for each capability, with the evidence and the grade behind it.
- The same check on every software version, so you can see what changed.
- A report you can share with partners.
</div>
</div>

See [responsibilities](architecture/verification-architecture.md#responsibilities) in the architecture.

**Where we fit:** Living Proof Verification™ is for anyone building robot
software who wants proof it's getting better: a developer comparing two
controllers, or a quality team checking a release. It doesn't train models; it
verifies the controllers you build. Picture one report that shows which version
does better, whether it meets the bar, and why.

## Current scope: available now / next

<div class="now-building" markdown>
<div markdown>
<span class="badge badge-now">Available now</span>

**Living Proof Verification™**, open-source:

- Robot verification in MuJoCo and Gazebo simulation for selected Unitree G1,
  Go1 and Booster T1 scenarios. Coverage and outcomes vary by robot, simulator
  and scenario ([Published qualification reports](https://docs.livingprooflabs.com/release-qualification/docs/reports/index.html))
- Versioned capability specifications and an explicit, versioned grading policy
- Verification reports with the latest grade, run history and evidence per robot
  and variant ([How to read a report](reading-reports.md))
</div>
<div markdown>
<span class="badge badge-next">Next</span>

- Robots and variants not yet on the published reports
- Broader simulator parity and scenario coverage
- Physical robots running the same scenarios, with partner companies
- **Living Proof Diagnosis™**: agents and people reviewing evidence and code
  together to suggest a path to a fix
</div>
</div>

**Not supported:** physical-robot execution. Reports are evidence for engineering
decisions, not safety certification; a simulation result applies only to its
declared context.

## Who it's for

- Robot software engineers who need to know what a change did to behavior.
- Test and QA leads who need repeatable, explainable results.
- Robot companies and integrators who need evidence they can share.

## Choose your path

<div class="reading-paths" markdown>
<div markdown>
### Run a verification
The [quickstart](quickstart.md) uses the verification report template to run a
Unitree G1 hallway scenario in MuJoCo and save a report in GitHub Actions.
</div>
<div markdown>
### Understand the vision
Follow the [requirement-to-improvement loop](vision.md), with a shared vocabulary
for specifications, evidence, assessments and policy.
</div>
<div markdown>
### See how verification fits together
Read the [verification architecture](architecture/verification-architecture.md)
for the original design and migration history. The quickstart points to the
maintained workflow.
</div>
<div markdown>
### Find your part
Choose a [project manual](#project-directory) for commands, contracts, execution,
reporting or contribution. Each project owns its technical detail.
</div>
</div>

Search on this site covers this introduction and its local reference pages.
Open a project's manual to search that project's documentation.

<a id="find-your-task"></a>
<a id="published-manuals"></a>
<a id="livingproof"></a>

## Project directory

New here? Start with the [Quickstart](quickstart.md) to run the template workflow
and open its report. Then find the project for your part of the work.

### Demos, workflows, and CI actions

- **Release qualification** — Qualifies release candidates across robot, simulator and scenario combinations before template promotion. [Reports](https://docs.livingprooflabs.com/release-qualification/docs/reports/index.html) · [GitHub](https://github.com/Living-Proof-Labs/release-qualification)
- **Auditorium venue verification** — Venue-specific simulation proof of concept for auditorium navigation: worlds, scenarios, and evidence reports using Living Proof. [Reports](https://docs.livingprooflabs.com/livingproof-venue-auditorium/) · [GitHub](https://github.com/Living-Proof-Labs/livingproof-venue-auditorium)
- **TurtleBot3 Burger example** — Customer-style Living Proof verification example for ROBOTIS TurtleBot3 Burger in MuJoCo (simulation only). [Reports](https://docs.livingprooflabs.com/example-robotis-burger/) · [GitHub](https://github.com/Living-Proof-Labs/example-robotis-burger)
- **Living Proof repository template** — Boilerplate repository template for repositories that contribute to Living Proof verification. [Reports](https://docs.livingprooflabs.com/livingproof-template/) · [GitHub](https://github.com/Living-Proof-Labs/livingproof-template)
- **Verification report template** — Starter repository for verifying a robot in simulation and building reports with Living Proof. [Report](https://docs.livingprooflabs.com/verification-report-template/) · [GitHub](https://github.com/Living-Proof-Labs/verification-report-template)
- **Verify Action** — Runs verification in GitHub Actions. [Docs](https://docs.livingprooflabs.com/verify-action/) · [GitHub](https://github.com/Living-Proof-Labs/verify-action)
- **Report Action** — Publishes reports from stored verification results. [Docs](https://docs.livingprooflabs.com/report-action/) · [GitHub](https://github.com/Living-Proof-Labs/report-action)
- **Release Action** — Versions, tags, and creates GitHub releases. [Docs](https://docs.livingprooflabs.com/release-action/) · [GitHub](https://github.com/Living-Proof-Labs/release-action)
- **PyPI Action** — Reusable GitHub Actions to verify and publish PyPI release artifacts. [Docs](https://docs.livingprooflabs.com/pypi-action/) · [GitHub](https://github.com/Living-Proof-Labs/pypi-action)

### High-level integration and reporting

- **LivingProof** — The command-line entry point and its installed plugins. [Docs](https://docs.livingprooflabs.com/livingproof/) · [Integrated verification report (mock run)](https://docs.livingprooflabs.com/livingproof/verification-report/) · [GitHub](https://github.com/Living-Proof-Labs/livingproof)
- **Living Proof Verifier** — Produces verification results and evidence. [Docs](https://docs.livingprooflabs.com/livingproof-verifier/) · [GitHub](https://github.com/Living-Proof-Labs/livingproof-verifier)
- **Living Proof Reporter** — Displays stored results in a browser. [Docs](https://docs.livingprooflabs.com/livingproof-reporter/) · [GitHub](https://github.com/Living-Proof-Labs/livingproof-reporter)
- **Living Proof Results** — Defines the result format and storage interface. [Docs](https://docs.livingprooflabs.com/livingproof-results/) · [GitHub](https://github.com/Living-Proof-Labs/livingproof-results)
- **GitHub Actions results storage** — Stores and retrieves results as GitHub Actions artifacts. [Docs](https://docs.livingprooflabs.com/livingproof-results-github-actions/) · [GitHub](https://github.com/Living-Proof-Labs/livingproof-results-github-actions)

### Specifications and robots

- **Robot capability specifications** — Write or review capability requirements, conditions and acceptance criteria, plus the robot manifest schema. [Docs](https://docs.livingprooflabs.com/robot-capability-specs/) · [GitHub](https://github.com/Living-Proof-Labs/robot-capability-specs)
- **Unitree G1** — Robot package for the Unitree G1 humanoid. [Docs](https://docs.livingprooflabs.com/livingproof-unitree-g1/) · [GitHub](https://github.com/Living-Proof-Labs/livingproof-unitree-g1)
- **Unitree Go1** — Robot package for the Unitree Go1 quadruped. [Docs](https://docs.livingprooflabs.com/livingproof-unitree-go1/) · [GitHub](https://github.com/Living-Proof-Labs/livingproof-unitree-go1)
- **Booster T1** — Robot package for the Booster T1 humanoid. [Docs](https://docs.livingprooflabs.com/livingproof-booster-t1/) · [GitHub](https://github.com/Living-Proof-Labs/livingproof-booster-t1)
- **Living Proof Robot** — Robot interfaces and deterministic test doubles. [Docs](https://docs.livingprooflabs.com/livingproof-robot/) · [GitHub](https://github.com/Living-Proof-Labs/livingproof-robot)

### Evaluators and health

- **Evaluator contract** — Shared observable vocabulary, observation bindings, evaluator contracts and result formats. [Docs](https://docs.livingprooflabs.com/livingproof-evaluator/) · [GitHub](https://github.com/Living-Proof-Labs/livingproof-evaluator)
- **Scenario evaluator** — Grades versioned scenario checks against recorded observations and cited limits, including MCAP through observation bindings. [Docs](https://docs.livingprooflabs.com/livingproof-evaluator-scenario/) · [GitHub](https://github.com/Living-Proof-Labs/livingproof-evaluator-scenario)
- **Health evaluator** — Reports advisory metrics from recorded observations without grading the robot or establishing physical robot health. [Docs](https://docs.livingprooflabs.com/livingproof-evaluator-health/) · [GitHub](https://github.com/Living-Proof-Labs/livingproof-evaluator-health)
- **Model Context Protocol (MCP) evaluator** — Released tools for human-assisted review of saved runs without rewriting original evidence. Customer-template adoption is tracked separately. [Docs](https://docs.livingprooflabs.com/livingproof-evaluator-mcp/) · [GitHub](https://github.com/Living-Proof-Labs/livingproof-evaluator-mcp)
- **Run evaluator** — Checks execution and evidence suitability separately from the robot outcome. [Docs](https://docs.livingprooflabs.com/livingproof-evaluator-run/) · [GitHub](https://github.com/Living-Proof-Labs/livingproof-evaluator-run)
- **Health observation** — Time-indexed robot wellness and health observation plugin. [Docs](https://docs.livingprooflabs.com/livingproof-health/) · [GitHub](https://github.com/Living-Proof-Labs/livingproof-health)

### Simulators and worlds

- **MuJoCo simulator** — Runs selected published robot scenarios in MuJoCo. [Docs](https://docs.livingprooflabs.com/livingproof-sim-mujoco/) · [GitHub](https://github.com/Living-Proof-Labs/livingproof-sim-mujoco)
- **Gazebo simulator** — Runs selected published robot scenarios in Gazebo; coverage varies by robot and scenario. [Docs](https://docs.livingprooflabs.com/livingproof-sim-gazebo/) · [GitHub](https://github.com/Living-Proof-Labs/livingproof-sim-gazebo)
- **Test worlds** — Versioned, engine-neutral robot test worlds. [Docs](https://docs.livingprooflabs.com/livingproof-worlds/) · [GitHub](https://github.com/Living-Proof-Labs/livingproof-worlds)
- **Living Proof Sim** — Simulator interfaces and deterministic test doubles. [Docs](https://docs.livingprooflabs.com/livingproof-sim/) · [GitHub](https://github.com/Living-Proof-Labs/livingproof-sim)

### Shared libraries, standards, and sites

- **Common library** — Shared version and provenance utilities. [Docs](https://docs.livingprooflabs.com/livingproof-common/) · [GitHub](https://github.com/Living-Proof-Labs/livingproof-common)
- **Collaboration guidelines** — Shared contribution and engineering standards for every project. [Docs](https://docs.livingprooflabs.com/collaboration-guidelines/) · [GitHub](https://github.com/Living-Proof-Labs/collaboration-guidelines)
- **Organization directory** — This documentation source and the repository inventory. [This site](https://docs.livingprooflabs.com/) · [GitHub](https://github.com/Living-Proof-Labs/.github)
- **Documentation site publisher** — Builds and deploys docs.livingprooflabs.com. [Maintainer guide](https://github.com/Living-Proof-Labs/living-proof-labs.github.io/blob/main/README.md) · [GitHub](https://github.com/Living-Proof-Labs/living-proof-labs.github.io)
- **Website** — The Living Proof Labs website. [Website](https://livingprooflabs.com/) · [GitHub](https://github.com/Living-Proof-Labs/website)

Archived reference: `unitree-foxglove-sdk`, a robot visualization example, is
archived and private (no longer publicly accessible).

Each manual is published independently. Its source can be newer than its package
release; check Version and source before installation.

## Help improve the documentation

Report manual corrections in the relevant project. This introduction, the vision,
the architecture and the directory are authored in the
[`.github` repository](https://github.com/Living-Proof-Labs/.github/tree/main/docs);
[open an organization documentation issue](https://github.com/Living-Proof-Labs/.github/issues)
for corrections.

## Version and source

The root site publishes one pinned `.github` revision; its Version and source page
names both that content revision and the publisher revision. Historical rendered
copies are not maintained; use source history for earlier revisions.
Documentation identity is separate from each project's package or catalog release.

Contributors follow [guidelines v6.0.0](https://github.com/Living-Proof-Labs/collaboration-guidelines/tree/v6.0.0)
and this repository's [working agreement](../AGENTS.md). See
[license](https://docs.livingprooflabs.com/license.html). No private security
reporting route is documented here.
