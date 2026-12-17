<!-- SPDX-License-Identifier: Apache-2.0 -->

# How to read a robot report

A report answers **what this robot configuration did in this scenario, with
these inputs**. It is not a general rating of the robot. Start with the
[report examples](https://docs.livingprooflabs.com/livingproof-reporter/examples/pass/), then
open one dated run rather than relying only on the latest-result page.
The [glossary](vision.md#glossary) defines trials, assessments, grades, pass bars
and Wilson intervals.

## 1. Identify what was tested

Read the scenario, robot software configuration, world, simulator and run identity.
The robot package release and the controller's software version are different
identities. Check the specification revision and the pinned releases in the
report's provenance or full lossless report, not today's newest release tags.

A verification manifest and lock describe the intended input bundle. Recorded
source identities and digests are the evidence for what was actually consumed;
a declared pin alone does not prove execution used those bytes. Missing or
conflicting provenance limits what you can conclude.

When comparing runs, check what changed: controller, control mode, pose source,
world traversal, specification, trial plan and evaluator versions can all matter.
A fixed-forward hallway test and a route-following corner test do not isolate the
same control behavior. Reusing a world does not make two scenarios equivalent.

## 2. Read the evaluators separately

| Result | Question it answers | What it does not establish |
| --- | --- | --- |
| **Scenario** | Did the observed behavior meet the scenario's requirements? Expand each step for the measurement, limit, time and trial result. | Why a failure happened, or whether the evidence is complete. |
| **Run Integrity** | Did the run satisfy the listed test-system checks? Read the evaluator version, individual checks and findings. | That the robot passed the scenario, or that every possible provenance and sensing problem was checked. |

For example, Run Integrity's completeness check can confirm that every planned
trial has an observation file. A 100% completeness result is not 100% robot
reliability. A test-system `ERROR` is not a failed robot capability. Missing
evidence must not silently become a pass. Older report versions may omit an
evaluator card; inspect the underlying JSON rather than assume it ran or passed.

The verifier stores the assessments and policy decisions. The reporter renders
them; reopening a report does not rerun the robot or regrade its evidence.
A green continuous-integration workflow can successfully publish a robot FAIL.

### Run Integrity checks and terms

Run Integrity asks one question: can this run be trusted as a test? Its panel
answers "This run can be trusted." or "This run can't be trusted." first, then
lists its checks. A Run Integrity failure is about the test system, not the
robot. Treat that run as inconclusive: it says nothing either way about the
robot's capability.

The five checks:

- **Every trial has its data**: each planned trial left an observation file
  and a recording, none of them missing, cut short or empty.
- **Set-up matches the verification lock**: the runner, world, configuration,
  specs and verifier the run recorded are the ones the lock names.
- **Plan, trials and lock agree on the trial count**: the plan, the trials that
  actually ran and the lock all say the same number of trials, numbered 1 to N
  with none missing or repeated.
- **Trials ended for allowed reasons**: every trial that ended on its own
  recorded a stop reason, and the plan allows that reason.
- **Recordings are complete and usable**: each recording opens, has every
  required channel, keeps its timestamps in order, has no gap longer than the
  limit, and matches `media.json`.

**Not checked** means the run did not record something, so there was nothing to
compare. For example, a run that did not record which verifier it used cannot
be compared with the lock on that point. A not-checked item is not a pass and
not a fail; it is a gap in what this run can show.

**Settings used** lists the limits a check applied, such as the allowed stop
reasons, the channels every recording needs and the longest allowed gap.
**Default** next to a setting means the plan set none, so the check used the
standard setting.

Terms in the panel:

- **Verification lock**: the file that fixes which runner, world, configuration,
  specs and verifier a run is meant to use. It is the reference the set-up is
  compared with.
- **Observation file**: what one trial recorded about how it went, such as how
  long it ran and why it stopped.
- **MCAP recording**: a trial's data log, stored as a `.mcap` file. You can open
  it to replay what the robot and the simulator did.
- **`media.json`**: the run's list of the recordings it made, with each file's
  size and checksum, so a recording can be matched to the run.
- **Stop reason**: why a trial ended, for example the scenario's time limit or
  the mission being done. `simulation-broken` means the simulator itself
  failed, so that trial cannot be trusted; it is never allowed, whatever the
  plan lists.
- **Channel**: one stream of data in a recording. Unless the plan names others,
  every recording needs `/base_pose` and `/joint_states`, with messages in each.
- **Gap**: time with no new data on a channel. A gap longer than the limit means
  data was lost, so the recording cannot fully show what happened.

## 3. Read the trial plan before the percentage

Look for the number of trials, how many passed and how many the plan required.
Use this run's pass bar, not a universal threshold. `PASS`, `FAIL` and
`INSUFFICIENT_EVIDENCE` describe the stored policy outcome; they are not diagnoses.
Current hallway reports use `repeated-outcome@1.0.0`: “3 of 3 repeats agree”,
with no Wilson interval or threshold; the k-of-n and 95% interval guidance here
applies to corner reports.

The reported 95% confidence interval expresses uncertainty in the success tally,
not a separate pass condition or a guarantee about deployment.

For a concrete, archived example, the [T1 left-corner run from 18 November 2026](https://docs.livingprooflabs.com/livingproof-verification/reports/booster-t1/stock-mujoco-corner-left/runs/44253837813/)
records one pass out of one simulated trial, with one required. Its Wilson 95%
interval is approximately 21–100%. That is evidence of one success, not proof
of reliable physical-robot performance. Repeating an identical deterministic
trial also does not demonstrate robustness across different conditions.

## 4. Inspect the limits and the evidence

Use the scenario's stated limits and their inputs. Where a lateral limit is
robot-normalised, a wider robot can have less permitted deviation in the same
hallway. The example above uses half the clear hallway width minus half the
robot width: `1.5 / 2 - 0.541 / 2 = 0.4795 m`. That is the declared route-deviation
limit, not a universal robot score or a substitute for wall-contact checks.

Open the trial observations and available video or MCAP recording to investigate
the measurements. Read the evidence-retention notice: downloadable recordings
can expire even while the report and its stored decisions remain available.
An expired or missing file is unavailable evidence, not fresh verification of
its contents. Preserve the run-specific link, identities and checksums when
sharing a finding. Each new execution should retain its own identity and evidence;
a moving latest-result page is navigation, not an immutable comparison reference.

## 5. State the conclusion at the right scope

Prefer “T1 stock passed this left-corner scenario in one MuJoCo trial” to “T1 can
navigate corners reliably.” These simulation reports are not physical-robot
verification or safety certification. Simulator-supplied pose can support a
control test without testing perception; check the actual configuration before
claiming either. A suggested cause of failure remains a hypothesis.

For the tools behind the report, see the
[verification architecture](architecture/verification-architecture.md#responsibilities),
[verifier manual](https://docs.livingprooflabs.com/livingproof-verifier/) and
[reporter manual](https://docs.livingprooflabs.com/livingproof-reporter/).
