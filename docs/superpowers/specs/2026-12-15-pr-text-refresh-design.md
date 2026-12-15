# Refresh the PR title and description after a follow-up

## Intent

After a follow-up run pushes new commits, the pull request title and description still describe the state at creation. The agent cannot edit the PR itself, so ProPR must keep the PR text in step with the code.

## Behaviour

- **When:** at the end of a follow-up that pushed a commit (also partial and recovered publications), after the completion comment is published. Best effort: never fails the run, bounded by a timeout (~60 s).
- **Skipped when** the repository's `.propr/workflow.yml` sets `pull_request.refresh_description: false`, or no small model (`summarization.agent_alias`) is configured.
- **Input to the small model:** current title (status slot removed), current body (status block and visual preview section removed), the PR's commit subjects (up to 50), changed files with additions/deletions (up to 100), and the follow-up's summary.
- **Output:** updated title and body in tagged sections, or `UNCHANGED`. The prompt asks to keep the body's structure, headings and anything a person wrote, fix only what is no longer true or missing, and change the title only when it no longer describes the PR.
- **Checks in code before writing:** body non-empty and within GitHub's limit; the title keeps any leading `[…]` prefix verbatim; if the current title is `type(scope)?: …`, the new one must be too, otherwise the old title stays. Output passes secret redaction.
- **Write:** through the shared body writer, under the PR body lock the status sync uses, so the status block is carried over and the title keeps its live status slot. The visual preview section is appended back. Nothing changed means no PATCH, so no `edited` event and no check reruns.
- **No new follow-up:** `pull_request.edited` does not start follow-ups. A title change reruns checks listening to `edited` once, which lets a title check pass.

## Approaches

1. **Small model revises the current description (chosen).** Works with any PR template, keeps human edits, one small call per follow-up.
2. Rebuild from the template like at creation. No model call, but the summary covers one run only and human edits are overwritten.
3. The follow-up agent writes the new text in its report. Best informed, but needs prompt changes and output parsing for every agent type.

## Setting

`pull_request.refresh_description` in `.propr/workflow.yml`, default `true`. No migration, no API/CLI/UI change.

## Left to the builder

Exact prompt wording, the tagged output format, and placing the lock-held title write (extend `updatePullRequestBody` with an optional title).
