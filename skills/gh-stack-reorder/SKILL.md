---
name: gh-stack-reorder
description: Use when reordering layers of a gh stack whose PRs are already open on GitHub, such as moving a PR to the top or bottom, putting approved PRs first, or moving a PR whose reviewer is away to the end.
disable-model-invocation: true
---

# Reorder a gh stack

GitHub marks an open PR **merged** the moment its head commit is contained in its base branch.
It then deletes the head branch,
retargets the PRs above it,
and the same thing can cascade up the stack.
A merged PR cannot be reopened.
Its approvals are gone, and recovery means new PRs and new reviews.

A reorder creates exactly that state
if any rebuilt branch is pushed while PRs still point at their old bases.
`gh stack submit`, `push`, and `sync` push before they touch PR bases,
and `gh stack link <branch>` pushes too.
The gh-stack skill's restructure recipe, `unstack`, then `init`, then `submit`,
is the sequence that falsely merged approved PRs.

**You MUST publish a reorder only with `publish.ts` below.**
Do not run `gh stack submit`, `push`, `sync`, `link` with branch names,
or `git push` on a reordered stack.
Do not order pushes or base edits by hand.

## Procedure

1. Load the `gh-stack` skill.
2. Preflight.
   The tree MUST be clean.
   Run `git fetch origin`,
   then check that every stack branch equals its `origin/` counterpart.
   If any differs, stop and ask the user:
   the remote may have commits that are not local.
   Run `gh stack view --json` and note the old order and PR numbers.
3. Rebuild locally, bottom to top in the new order.
   For each branch, run
   `git rebase --onto <new parent> <old parent> <branch>`.
   - `<old parent>` is `origin/<branch below it in the old order>`.
     For the old bottom layer it is `$(git merge-base origin/main origin/<old bottom>)`.
   - The new bottom layer's `<new parent>` is that same old fork point, not the latest `main`.
     Keeping the base makes each layer's diff identical to what reviewers saw.
     Rebase onto `main` afterwards as a separate step, if asked.
   - On a conflict, resolve it, `git add`, `git rebase --continue`.
     Report every conflict you resolved in a layer that was approved:
     its diff no longer matches the approval.
4. Verify before anything leaves the machine.
   - `git diff origin/<old top> <new top>` MUST be empty unless you resolved conflicts.
   - Build and run the affected tests at every layer that lost a layer beneath it.
     A layer that compiled only because of code below it now fails.
5. Dry-run the publish, bottom to top in the new order:
   `bun {{skillDir}}/scripts/publish.ts <branch>...`
   Read the plan it prints.
6. Publish:
   `bun {{skillDir}}/scripts/publish.ts --apply <branch>...`

## What the script does

It snapshots every PR, then:

1. Unstacks the PRs on GitHub, since stacked PRs refuse base edits.
2. Points every PR that will move at the trunk.
   A head that is not in `main` cannot be marked merged there.
3. Pushes every rebuilt branch in one atomic push,
   leased against the PR heads in the snapshot.
4. Sets the new bases bottom-up, checking ancestry before each edit.
5. Relinks the stack by PR number, recreates local tracking,
   and compares each PR with its snapshot.

It aborts before touching anything if:
a layer is not built on the one below it,
a layer is empty or already in `main`,
a branch lacks exactly one open PR,
or a PR outside the list is based on a stack branch.

## Exit codes

| Exit | Meaning | Action |
|---|---|---|
| 0 | Published; every PR matches its snapshot apart from its base | Report the final order with PR links |
| 1 | Stopped. Every PR is still open, parked on `main` or its old base | Fix the reported cause, then rerun the same command. Reruns skip finished steps. Never finish by hand |
| 2 | Published, but some PRs changed beyond their base | Report every `CHANGED` line to the user. Do not revert anything without asking |

Expect `CHANGED` lines when the force push dismissed approvals,
when retargeting to `main` added CODEOWNERS review requests,
or when a size labeler relabeled a PR.

If a PR is already falsely merged, stop.
Tell the user which PRs and why, and wait for their decision.

## Red flags

| Thought | Reality |
|---|---|
| "`gh stack submit` updates the bases" | It pushes first. That push is the trap |
| "I'll retarget the risky PR, then submit" | The script retargets every PR that moves. Hand-picking misses one |
| "I'll push bottom-up so nothing lands in its base" | Any order can still expose a head inside a stale base |
| "`gh stack link` doesn't push" | It does when given branch names. The script passes PR numbers |
| "The user said push it now" | The script is the fast path. A false merge costs re-reviews |
