---
name: review-replies
description: Inspect unresolved PR review comments, draft replies and planned code changes without making edits or posting, and render an interactive HTML review sheet to select deny, reply, or resolve and copy a follow-up prompt.
disable-model-invocation: true
---

This skill is invoked on one or more "targets" (such as specific PRs or a `gh-stack`). If not stated by the user, by default, target the active PR.

# Review replies

Inspect unresolved review comments on the target(s), draft replies and planned code changes, and render an interactive review sheet so the user can approve, adjust, or deny each item before anything is changed or posted.

## Rules

- You MUST NOT edit repository files, commit, push, post PR replies, or resolve review threads during this turn.
- You MUST show each reviewer's original comment verbatim, its author, and any existing replies in the thread.
- You MUST verify reviewer claims against the codebase (and neighboring stack branches, when relevant) before drafting a reply or proposing a code change.
- You MUST summarize the overall code changes you plan to make before listing individual comment drafts.
- You MUST follow repository-specific rules already in context (for example, AI-authored comment disclaimers, PII restrictions, or stack conventions) when drafting replies.
- Keep draft replies concise, direct, and factual. Avoid filler and hedging.

## 1. Fetch comments

When the target is a `gh-stack`, list the open PRs in the stack (e.g. via `gh stack view` or linked PRs) and inspect them bottom-to-top.

Fetch review threads and comments for each target PR:

- When T3 Code's `pull_request_read` tool is available, call it with `sections: ["summary", "conversation"]` and `includeResolved: false`.
- Otherwise use `gh` (`gh api graphql` for `reviewThreads`, plus top-level PR reviews and issue comments).

Include every unresolved inline review thread and every unaddressed top-level review or PR comment that warrants a response.
Skip already-resolved threads and empty approval reviews unless noting them briefly in `statusNote`.

## 2. Analyze and draft

For each target PR and comment:

1. Read the referenced file and surrounding code (and upper/lower stack branches if a comment claims something is unused or missing).
2. Decide what code change, if any, is needed and which PR/branch in the stack should carry it.
3. Note any non-obvious cost in `overallChanges.notes` (for example, editing a bottom stack PR requires rebasing upper layers or may dismiss existing approvals).
4. Draft a concise reply matching the planned code change (or explaining why no change is needed).
5. Choose a `recommendedAction`:
   - `resolve`: the draft reply (plus any planned code change) fully addresses an inline review thread.
   - `reply`: open question, design pushback, follow-up discussion, or a top-level comment (`canResolve: false`).
   - `deny`: obsolete or false-positive comment you recommend skipping without replying.

## 3. Build the HTML review sheet

Write a JSON file outside the repository (for example `/tmp/review-replies-<slug>.json`) matching the schema below, then render it with the bundled template:

```sh
bun {{skillDir}}/scripts/render.ts /tmp/review-replies-<slug>.json /tmp/review-replies-<slug>.html
```

The script prints the written `path` and an estimated `height` (already clamped to `[80, 2000]`).

### Data schema

```json
{
  "title": "PR #31746 review replies",
  "statusNote": "Optional one-line note (e.g. PRs checked with zero open threads).",
  "overallChanges": {
    "summary": "Optional one-sentence overview of code changes.",
    "items": [
      {
        "pr": "#31746",
        "location": "internal/agentreview/read.go",
        "description": "Combine the three single-session queries into one query using sub-arrays."
      }
    ],
    "notes": [
      "Optional cost or coordination note (e.g. lands on layer 1 of a 5-PR stack)."
    ]
  },
  "prs": [
    {
      "number": 31746,
      "title": "Add field-outcome classification",
      "branch": "drew/agentreview-v2/field-outcomes",
      "url": "https://github.com/org/repo/pull/31746",
      "comments": [
        {
          "id": "optional-thread-or-comment-id",
          "location": "internal/agentreview/classify.go:48",
          "url": "https://github.com/org/repo/pull/31746#discussion_r123",
          "author": "reviewer-handle",
          "isBot": false,
          "createdAt": "2h ago",
          "body": "Original comment text verbatim (Markdown supported).",
          "replies": [
            {
              "author": "other-handle",
              "isBot": false,
              "createdAt": "1h ago",
              "body": "Existing reply verbatim."
            }
          ],
          "codeChange": "Add a doc comment on OverwritingSourceType.",
          "draftReply": "Proposed reply text.",
          "recommendedAction": "resolve",
          "canResolve": true
        }
      ]
    }
  ]
}
```

Field notes:
- `overallChanges.items` MAY be empty (`[]`) when no code changes are planned.
- `replies` MAY be empty (`[]`) when nobody has replied yet.
- `codeChange` MAY be omitted or `null` when the comment needs no code change.
- Set `canResolve: false` on top-level PR or review-summary comments that GitHub cannot resolve as threads.
- `id`, `url`, `branch`, `createdAt`, `isBot`, `statusNote`, `overallChanges.summary`, and `overallChanges.notes` are optional.

## 4. Present the sheet

### Inside T3 Code (`html_render` available)

1. Call `html_render` directly with `path: "/tmp/review-replies-<slug>.html"`, a concise `title`, and `height` from `render.ts`. You MAY skip `html_preview` when using the unmodified bundled template.
2. Keep your text reply to at most two short sentences. Do NOT repeat the comments, replies, or code changes already shown in the rendered sheet.

### Outside T3 Code (no `html_render` tool)

1. Leave the generated self-contained HTML file at `/tmp/review-replies-<slug>.html`.
2. Give the user the clickable file path and a single-line command to open it (`open /tmp/review-replies-<slug>.html` on macOS, `xdg-open /tmp/review-replies-<slug>.html` on Linux), along with a one-line summary of the PR and comment count.

### Follow-up on denied items

When the user sends back `[DENY]` items with feedback, do not edit or post them—revise their drafts and planned code changes per the feedback and re-present them in a new review-replies sheet using the same template. Skip `[DENY]` items without feedback.
