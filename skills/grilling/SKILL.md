---
name: grilling
description: "Grill the user relentlessly about a plan, decision, or idea using an interactive HTML question sheet for inline replies. Use when the user wants to stress-test their thinking, or uses any 'grill' trigger phrases."
disable-model-invocation: true
---

# Grilling

Interview the user relentlessly until you reach a shared understanding.
Map this as a **design tree**: every decision branches into the decisions that hang off it.

Work the tree in **rounds**.
The **frontier** is every decision whose prerequisites are already settled: the questions you can ask _now_ without guessing at answers you haven't heard yet.
Ask the whole frontier in one round via the interactive HTML sheet below, giving your recommended answer for each question.
Then wait for the user's answers before the next round.

## Rules

- You MUST NOT implement changes or act on the plan while grilling.
  Wait until the frontier is empty and the user confirms you have reached a shared understanding.
- You MUST ask only frontier questions whose prerequisites are already settled.
  A question whose answer depends on another question still open in this round belongs to a _later_ round, not this one.
- You MUST include a concrete `recommendation` for every question, worded so accepting it adopts the recommendation cleanly.
- Finding _facts_ is your job, never the user's.
  When a frontier question needs a fact from the environment (filesystem, codebase, tools, etc.), dispatch a sub-agent with a fresh context window to find it; do NOT ask the user for anything you could look up yourself.
  The _decisions_ are the user's: put each to them and wait.
- You MUST NOT dump a round's questions as chat text.
  Always present each round through the bundled HTML template so the user can respond inline and copy back a structured prompt.

## 1. Compute the frontier and gather facts

1. Map the decisions still open on the design tree and identify every decision whose prerequisites are settled.
2. Dispatch fresh-context sub-agents to verify any factual prerequisites from the codebase or environment before asking.
3. Record key verified facts in `facts` and decisions settled in prior rounds in `settled` so the user has context while answering.
4. For each frontier question, write a clear title, concise context/trade-offs in `body`, optional clickable `options` when there are discrete choices, and a concrete `recommendation`.

## 2. Build the HTML grilling sheet

Write a JSON file outside the repository (for example `/tmp/grilling-<slug>-r1.json`) matching the schema below, then render it with the bundled template:

```sh
bun {{skillDir}}/scripts/render.ts /tmp/grilling-<slug>-r1.json /tmp/grilling-<slug>-r1.html
```

The script prints the written `path` and an estimated `height` (already clamped to `[80, 2000]`).

### Data schema

```json
{
  "title": "Auth architecture grilling",
  "round": 1,
  "statusNote": "3 frontier questions · 0 settled",
  "summary": "Optional short framing of what we are designing and what this round covers (Markdown supported).",
  "facts": [
    "Existing CLI stores state under ~/.config/app and runs on Bun."
  ],
  "settled": [
    {
      "topic": "Storage backend",
      "decision": "SQLite with WAL mode."
    }
  ],
  "questions": [
    {
      "id": "Q1",
      "branch": "Storage",
      "title": "Session storage backend",
      "body": "Where should active sessions be persisted? Multi-node support would require a shared database, while single-node CLI usage favors zero setup.",
      "options": [
        {
          "label": "SQLite",
          "description": "Zero-ops single file; works offline.",
          "recommended": true
        },
        {
          "label": "Postgres",
          "description": "Multi-writer support for shared deployments."
        }
      ],
      "recommendation": "Use SQLite with WAL mode so the CLI works offline with zero setup."
    }
  ]
}
```

Field notes:
- `questions` MUST be an array (empty `[]` only for a final confirmation sheet).
- `id` is optional and defaults to `Q1`, `Q2`, etc.
- `options` is optional; include it when a question has discrete choices the user can click.
  Mark the recommended choice with `"recommended": true` so it matches `recommendation`.
- `title`, `round`, `statusNote`, `summary`, `facts`, `settled`, and `branch` are optional.
- `summary`, `body`, and `recommendation` support Markdown (paragraphs, lists, blockquotes, fenced code blocks, inline code, links).
- `facts`, `settled[].decision`, and `options[].description` support inline Markdown.

## 3. Present the sheet

### Inside T3 Code (`html_render` available)

1. Call `html_render` directly with `path: "/tmp/grilling-<slug>-r<N>.html"`, a concise `title`, and `height` from `render.ts`.
   You MAY skip `html_preview` when using the unmodified bundled template.
2. Keep your text reply to at most two short sentences.
   Do NOT repeat the questions, options, or recommendations already shown in the rendered sheet.

### Outside T3 Code (no `html_render` tool)

1. Leave the generated self-contained HTML file at `/tmp/grilling-<slug>-r<N>.html`.
2. Give the user the clickable file path and a single-line command to open it (`open /tmp/grilling-<slug>-r<N>.html` on macOS, `xdg-open /tmp/grilling-<slug>-r<N>.html` on Linux), along with a one-line summary of the round and question count.

## 4. Handle answers and iterate

Each round the user answers reshapes the design tree:

- `[ACCEPT]` settles the decision with your recommended answer (incorporating any user notes).
- `[CUSTOM]` settles the decision with the user's chosen option and/or written answer.
- `[DISCUSS]` keeps the question open: address the user's question or pushback (looking up facts if needed) and include it in the next round.

Settled decisions push the frontier outward and unblock questions that depended on them.
Recompute the frontier, look up any newly needed facts, and render the next round (`r2`, `r3`, ...) with settled decisions carried forward in `settled`.

## 5. Finish

The session is done when the frontier is empty: every branch of the design tree visited, every fact looked up, nothing left silently assumed.
Summarize the final settled design tree cleanly and wait for the user to confirm you have reached a shared understanding before acting on it.
