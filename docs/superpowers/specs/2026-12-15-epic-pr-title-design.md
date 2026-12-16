# Epic PR titles that follow the repository's title convention

## Why

Epic pull requests are titled `[Epic] <plan name>`, hard-coded. Repositories whose checks require PR titles
in the commit format `<type>: <description>` fail every epic PR until someone renames it. Ordinary ProPR PRs
already follow the repository's convention through the `## title` section of `.propr/pr-template.md`; epic
PRs do not. ProPR itself also recognises an epic PR by that `[Epic]` prefix when it handles webhooks.

## Goals

- Epic PRs are created with a commit-format title by default: `feat: <plan name>`.
- A repository can choose its own epic title, including the old `[Epic] <plan name>`.
- ProPR recognises its epic PRs without relying on the title.
- Epic PRs that are already open keep working.

## Non-goals

- The epic tracking issue keeps its `[Epic] <plan name>` title (issues are not subject to PR title checks).
- No change to the title status slot (`○ 0/N`), which is placed in front of whatever title is chosen.
- No rename of epic PRs that already exist.

## Approaches

1. **New `## epic_title` section in `.propr/pr-template.md` with a `{{plan_name}}` placeholder (chosen).**
   Uses the file ordinary PRs already use; per repository; the old title stays available.
2. Reuse the `## title` section with the plan name as `{{issue_title}}`. Rejected: a common template
   `{{issue_title}}` (issue titles written in commit format) would yield a bare plan name, which still fails.
3. An instance or repository setting such as `epicPrTitlePrefix`. Rejected: a second, separate place for
   title conventions next to the template.

## Design

- **Title.** Both creation sites (draft PR at plan start in `epicPRService.ensureEpicPR`, and the late
  creation after the first child merge in `epicPRHandler.createEpicPR`) build the title from:
  - the repository's `## epic_title` section, read from `.propr/pr-template.md` at the head of the epic PR's
    target branch, rendered with `{{plan_name}}` (and `{{repository}}`, `{{branch}}`); otherwise
  - the default: the plan name as is when it already starts with a commit-format header
    (`type: ` / `type(scope): ` / `type!: `), else `feat: <plan name>`.
  - An empty render, a missing or unreadable template keeps the default (never fails PR creation).
  - The late-creation fallback without plan details uses the epic branch name as the plan name.
- **Placeholder.** `plan_name` is added to the template placeholders; it renders empty outside `epic_title`.
- **Recognition.** `planIssueTracking` treats a PR as an epic PR when its head branch matches the epic branch
  pattern (`isEpicBranch`), or, for PRs created before this change, when its title starts with `[Epic]`
  (after the status slot).
- **Docs.** `docs/docs/features/pr-templates.md` documents `epic_title` and `{{plan_name}}`; validation and
  the `propr init` scaffold list the new section automatically.

## Upgrade

No migration and no setting. Epic PRs opened before the upgrade keep their title and are still recognised.

## Left to the builder

Where the small template loader for core lives, and test placement.
