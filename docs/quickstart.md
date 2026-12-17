<!-- SPDX-License-Identifier: Apache-2.0 -->

# Quickstart

Use the [verification report template](https://github.com/Living-Proof-Labs/verification-report-template)
to run a Unitree G1 hallway scenario in MuJoCo and build your own report. This
runs in simulation, not on a physical robot. The template pins its runtime; you
do not need to install Python or Docker on your computer to run the workflow.

## 1. Run the workflow

1. On the template repository, select **Use this template** to create a repo.
2. In your new repo, open **Actions → Verify and report → Run workflow**.
3. Open the completed workflow run. Download the
   `livingproof-report-<run>-<attempt>` artifact. The separate
   `livingproof-results-<run-id>-r1` artifact contains the original results.

Follow the [template's first-report instructions](https://github.com/Living-Proof-Labs/verification-report-template#get-your-first-report)
for the current artifact and viewing steps.

## 2. Read the result

Unzip the report artifact and serve the folder with a local web server. The
report shows the recorded verdict, the individual checks, and the evidence for
the pinned scenario. Start with [how to read a robot report](reading-reports.md)
or browse a [published example](https://docs.livingprooflabs.com/livingproof-reporter/examples/pass/).

## 3. Bring your own robot

The template README explains how to choose the installed robot, simulator,
scenario, and evaluator versions for the pinned runtime. Start there before
changing the workflow.

## Next steps

- See how the same observation can
  [meet one requirement and fail another](vision.md#see-it-today). Those
  historical bundles are separate from the report your workflow produces.
- Read [what a grade does, and does not, mean](vision.md#evaluation-is-not-diagnosis).
- Choose a [project manual](index.md#project-directory) for your part of the work.
