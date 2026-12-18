#!/usr/bin/env bun
/**
 * Publish a locally reordered gh-stack to GitHub without tripping GitHub's
 * "head is already in base" auto-merge.
 *
 * GitHub marks an open PR merged, and deletes its head branch, the moment its
 * head commit becomes an ancestor of its base branch. A reorder creates exactly
 * that state if a branch is force-pushed while PRs still point at their old
 * bases. This script never lets that happen:
 *
 *   1. unstack the PRs on GitHub (stacked PRs refuse base edits),
 *   2. point every PR that will move at the trunk,
 *   3. push all rebuilt branches in one atomic, leased push,
 *   4. set the new bases bottom-up, checking ancestry before each edit,
 *   5. relink the stack by PR number (branch arguments would push),
 *   6. re-track the stack locally, and diff each PR against its snapshot.
 *
 * Every step skips work that is already done, so rerunning after a failure is safe.
 *
 * Usage:
 *   bun publish.ts [--apply] [--remote origin] [--trunk main] <branch>...
 *
 * Branches are listed bottom to top in the NEW order and must already be rebuilt
 * locally. Without --apply the script only prints the plan.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

interface Pr {
  number: number;
  url: string;
  state: string;
  isDraft: boolean;
  title: string;
  body: string;
  baseRefName: string;
  headRefName: string;
  headRefOid: string;
  reviewDecision: string;
  labels: { name: string }[];
  reviewRequests: { login?: string; slug?: string; name?: string }[];
  latestReviews: { author: { login: string }; state: string }[];
  assignees: { login: string }[];
}

const PR_FIELDS =
  "number,url,state,isDraft,title,body,baseRefName,headRefName,headRefOid,reviewDecision,labels,reviewRequests,latestReviews,assignees";

function run(cmd: string[], opts: { allowFail?: boolean } = {}): { ok: boolean; out: string; err: string } {
  const p = Bun.spawnSync(cmd, { stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  const out = p.stdout.toString().trim();
  const err = p.stderr.toString().trim();
  if (!p.success && !opts.allowFail) {
    die(`command failed: ${cmd.join(" ")}\n${err || out}`);
  }
  return { ok: p.success, out, err };
}

function die(msg: string): never {
  console.error(`\n✗ ${msg}`);
  process.exit(1);
}

function log(msg: string) {
  console.log(msg);
}

function isAncestor(a: string, b: string): boolean {
  return run(["git", "merge-base", "--is-ancestor", a, b], { allowFail: true }).ok;
}

function sha(ref: string): string | null {
  const r = run(["git", "rev-parse", "--verify", "--quiet", `${ref}^{commit}`], { allowFail: true });
  return r.ok ? r.out : null;
}

function viewPr(n: number): Pr {
  return JSON.parse(run(["gh", "pr", "view", String(n), "--json", PR_FIELDS]).out);
}

async function sleep(ms: number) {
  await new Promise((r) => setTimeout(r, ms));
}

/** Polls until the PR reports `base` and is still open; GitHub applies base edits asynchronously. */
async function waitForBase(n: number, base: string) {
  for (let i = 0; i < 15; i++) {
    const pr = viewPr(n);
    if (pr.state !== "OPEN") die(`PR #${n} is ${pr.state}. Stop and report to the user.`);
    if (pr.baseRefName === base) return;
    await sleep(2000);
  }
  die(`PR #${n} did not switch its base to ${base}.`);
}

function parseArgs() {
  const args = process.argv.slice(2);
  let apply = false;
  let remote = "origin";
  let trunk = "";
  const branches: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--apply") apply = true;
    else if (a === "--remote") remote = args[++i];
    else if (a === "--trunk") trunk = args[++i];
    else if (a.startsWith("-")) die(`unknown flag ${a}`);
    else branches.push(a);
  }
  if (branches.length < 2) die("list at least two branches, bottom to top, in the new order.");
  if (new Set(branches).size !== branches.length) die("a branch is listed twice.");
  return { apply, remote, trunk, branches };
}

async function main() {
  const { apply, remote, branches, ...rest } = parseArgs();
  const repo = JSON.parse(run(["gh", "repo", "view", "--json", "nameWithOwner,defaultBranchRef"]).out);
  const trunk: string = rest.trunk || repo.defaultBranchRef.name;
  const trunkRef = `refs/remotes/${remote}/${trunk}`;

  log(`Fetching ${remote}…`);
  run(["git", "fetch", "--quiet", "--prune", remote]);
  const trunkSha = sha(trunkRef) ?? die(`${remote}/${trunk} not found.`);

  // Gather each layer: local tip, remote tip, open PR.
  const layers = branches.map((b) => {
    const local = sha(`refs/heads/${b}`) ?? die(`local branch ${b} not found.`);
    const remoteSha = sha(`refs/remotes/${remote}/${b}`);
    if (!remoteSha) die(`${remote}/${b} does not exist. Recreate it before reordering.`);
    const prs: Pr[] = JSON.parse(run(["gh", "pr", "list", "--head", b, "--state", "open", "--json", PR_FIELDS]).out);
    if (prs.length !== 1) die(`expected one open PR for ${b}, found ${prs.length}.`);
    return { branch: b, local, remoteSha, pr: prs[0] };
  });

  // The new chain must be linear, each layer non-empty, and nothing already in trunk.
  layers.forEach((l, i) => {
    const parent = i === 0 ? trunkSha : layers[i - 1].local;
    const parentName = i === 0 ? `${remote}/${trunk}` : layers[i - 1].branch;
    if (i > 0 && !isAncestor(parent, l.local)) die(`${l.branch} is not built on ${parentName}. Rebuild locally first.`);
    if (l.local === parent) die(`${l.branch} has no commits above ${parentName}.`);
    if (isAncestor(l.local, trunkSha)) die(`${l.branch} is already contained in ${remote}/${trunk}.`);
  });
  if (!isAncestor(trunkSha, layers[0].local)) {
    log(`! ${layers[0].branch} is not on the latest ${remote}/${trunk}. That is allowed, but PRs may show conflicts.`);
  }

  // A PR outside this list that is based on one of these branches would be orphaned or auto-merged.
  for (const l of layers) {
    const dependents: { number: number; headRefName: string }[] = JSON.parse(
      run(["gh", "pr", "list", "--base", l.branch, "--state", "open", "--json", "number,headRefName"]).out,
    );
    for (const d of dependents) {
      if (!branches.includes(d.headRefName)) {
        die(
          `PR #${d.number} (${d.headRefName}) is based on ${l.branch} but is not in the new order. Include it or retarget it first.`,
        );
      }
    }
  }

  const toPush = new Set(layers.filter((l) => l.local !== l.remoteSha).map((l) => l.branch));
  const plan = layers.map((l, i) => {
    const newBase = i === 0 ? trunk : layers[i - 1].branch;
    const curBase = l.pr.baseRefName;
    const detach = curBase !== trunk && (curBase !== newBase || toPush.has(l.branch) || toPush.has(curBase));
    return { ...l, newBase, curBase, detach };
  });

  log(`\nPlan for ${repo.nameWithOwner} (bottom → top):`);
  for (const p of plan) {
    const push = toPush.has(p.branch) ? `push ${p.remoteSha.slice(0, 10)} → ${p.local.slice(0, 10)}` : "no push";
    const detach = p.detach ? `, first retarget to ${trunk}` : "";
    log(`  #${p.pr.number} ${p.branch}: base ${p.curBase} → ${p.newBase}${detach}; ${push}`);
  }
  const stacks = new Map<number, number[]>();
  for (const l of layers) {
    const found: { number: number; pull_requests: { number: number }[] }[] = JSON.parse(
      run(["gh", "api", `repos/${repo.nameWithOwner}/stacks?pull_request=${l.pr.number}`]).out,
    );
    found.forEach((s) =>
      stacks.set(
        s.number,
        s.pull_requests.map((p) => p.number),
      ),
    );
  }
  const wanted = plan.map((p) => p.pr.number).join(",");
  const published =
    toPush.size === 0 &&
    plan.every((p) => p.curBase === p.newBase) &&
    stacks.size === 1 &&
    [...stacks.values()][0].join(",") === wanted;
  if (published) {
    log("\nThe stack is already published in this order. Nothing to do.");
    return;
  }
  if (!apply) {
    log("\nDry run. Rerun with --apply to execute.");
    return;
  }

  // Snapshot PR state once, so a rerun after a failure still compares against the original.
  const gitDir = run(["git", "rev-parse", "--path-format=absolute", "--git-common-dir"]).out;
  const stateDir = join(gitDir, "gh-stack-reorder");
  const key = createHash("sha1").update(branches.join("\n")).digest("hex").slice(0, 12);
  const snapshotPath = join(stateDir, `${key}.json`);
  let snapshot: Record<number, Pr>;
  if (existsSync(snapshotPath)) {
    snapshot = JSON.parse(readFileSync(snapshotPath, "utf8"));
    log(`Using existing snapshot ${snapshotPath}`);
  } else {
    snapshot = Object.fromEntries(layers.map((l) => [l.pr.number, l.pr]));
    mkdirSync(stateDir, { recursive: true });
    writeFileSync(snapshotPath, JSON.stringify(snapshot, null, 2));
    log(`Snapshot saved to ${snapshotPath}`);
  }

  // 1. Unstack on GitHub. Stacked PRs cannot have their base edited.
  const stackNumbers = new Set(stacks.keys());
  for (const n of stackNumbers) {
    log(`Unstacking GitHub stack #${n}…`);
    run(["gh", "stack", "unstack", String(n)]);
  }

  // 2. Park every PR that will move on the trunk. Its head is not in the trunk, so it stays open.
  for (const p of plan.filter((p) => p.detach)) {
    log(`Retargeting #${p.pr.number} to ${trunk}…`);
    run(["gh", "pr", "edit", String(p.pr.number), "--base", trunk]);
    await waitForBase(p.pr.number, trunk);
  }

  // 3. Before pushing, prove no PR head will land inside its base.
  for (const p of plan) {
    const pr = viewPr(p.pr.number);
    const baseTip =
      pr.baseRefName === trunk
        ? trunkSha
        : (layers.find((l) => l.branch === pr.baseRefName)?.local ?? sha(`refs/remotes/${remote}/${pr.baseRefName}`));
    if (!baseTip) die(`cannot resolve base ${pr.baseRefName} of #${p.pr.number}.`);
    if (isAncestor(p.local, baseTip))
      die(`pushing would put #${p.pr.number}'s head inside ${pr.baseRefName}. Nothing pushed.`);
  }

  if (toPush.size > 0) {
    log(`Pushing ${toPush.size} branch(es) atomically…`);
    const pushing = layers.filter((l) => toPush.has(l.branch));
    // Lease against the head recorded in the first snapshot, so a rerun never overwrites someone else's push.
    for (const l of pushing) {
      const original = snapshot[l.pr.number].headRefOid;
      if (l.remoteSha !== original)
        die(
          `${remote}/${l.branch} moved from ${original.slice(0, 10)} to ${l.remoteSha.slice(0, 10)} since the snapshot. Inspect it before pushing.`,
        );
    }
    run([
      "git",
      "push",
      "--atomic",
      remote,
      ...pushing.map((l) => `--force-with-lease=refs/heads/${l.branch}:${snapshot[l.pr.number].headRefOid}`),
      ...pushing.map((l) => `${l.local}:refs/heads/${l.branch}`),
    ]);
    run(["git", "fetch", "--quiet", remote]);
    for (const l of pushing) {
      if (sha(`refs/remotes/${remote}/${l.branch}`) !== l.local)
        die(`${remote}/${l.branch} does not match the local branch after the push.`);
    }
  }
  await sleep(3000);
  for (const p of plan) {
    const state = viewPr(p.pr.number).state;
    if (state !== "OPEN") die(`PR #${p.pr.number} is ${state} after the push. Stop and report to the user.`);
  }

  // 4. Set the final bases bottom-up; each base already sits strictly below its head.
  for (const p of plan) {
    const pr = viewPr(p.pr.number);
    if (pr.baseRefName === p.newBase) continue;
    const baseTip = p.newBase === trunk ? trunkSha : layers.find((l) => l.branch === p.newBase).local;
    if (!isAncestor(baseTip, p.local) || isAncestor(p.local, baseTip))
      die(`${p.newBase} is not strictly below ${p.branch}.`);
    log(`Setting #${p.pr.number} base to ${p.newBase}…`);
    run(["gh", "pr", "edit", String(p.pr.number), "--base", p.newBase]);
    await waitForBase(p.pr.number, p.newBase);
  }

  // 5. Relink by PR number. Branch arguments would make `gh stack link` push.
  log("Linking the stack on GitHub…");
  log(
    run(["gh", "stack", "link", "--base", trunk, ...plan.map((p) => String(p.pr.number))])
      .err.split("\n")
      .pop() ?? "",
  );

  // 6. Re-track locally in the new order.
  run(["gh", "stack", "unstack", "--local"], { allowFail: true });
  const init = run(["gh", "stack", "init", "--base", trunk, ...branches], { allowFail: true });
  if (!init.ok)
    log(
      `! Local tracking not updated: ${init.err}\n  Run: gh stack unstack --local && gh stack init --base ${trunk} ${branches.join(" ")}`,
    );

  // Report every PR field that differs from the snapshot, other than the intended base change.
  log("\nResult (bottom → top):");
  let drift = false;
  for (const p of plan) {
    const before = snapshot[p.pr.number];
    const after = viewPr(p.pr.number);
    const diffs: string[] = [];
    const cmp = (name: string, a: unknown, b: unknown) => {
      const sa = JSON.stringify(a);
      const sb = JSON.stringify(b);
      if (sa !== sb) diffs.push(`${name}: ${sa} → ${sb}`);
    };
    cmp("state", before.state, after.state);
    cmp("draft", before.isDraft, after.isDraft);
    cmp("title", before.title, after.title);
    cmp("body", before.body, after.body);
    cmp("reviewDecision", before.reviewDecision, after.reviewDecision);
    cmp("labels", before.labels.map((l) => l.name).sort(), after.labels.map((l) => l.name).sort());
    const who = (r: Pr["reviewRequests"][number]) => r.login ?? r.slug ?? r.name;
    cmp("reviewRequests", before.reviewRequests.map(who).sort(), after.reviewRequests.map(who).sort());
    const reviews = (x: Pr) => x.latestReviews.map((r) => `${r.author.login}:${r.state}`).sort();
    cmp("latestReviews", reviews(before), reviews(after));
    cmp("assignees", before.assignees.map((a) => a.login).sort(), after.assignees.map((a) => a.login).sort());
    if (after.baseRefName !== p.newBase) diffs.push(`base is ${after.baseRefName}, expected ${p.newBase}`);
    drift ||= diffs.length > 0;
    log(`  #${p.pr.number} ${p.branch} (base ${after.baseRefName}) ${after.url}`);
    diffs.forEach((d) => log(`      CHANGED ${d}`));
  }
  if (drift) {
    log("\nSome PRs changed beyond their base. Report each CHANGED line to the user.");
    log(`Snapshot kept at ${snapshotPath}`);
    process.exit(2);
  }
  rmSync(snapshotPath, { force: true });
  log("\nAll PRs match their snapshot apart from the new bases.");
}

await main();
