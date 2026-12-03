#!/usr/bin/env node
// wait-deploy.mjs — confirm a draft's preview is LIVE before its link goes to the owner, or (given the live
// branch) that a change on the live branch actually reached the live site.
//
// A preview address is predictable the moment a branch is named, but it only works once BlinkPages has
// built and bound that commit — usually about a minute after the pull request opens or the push lands.
// Hand it over earlier and the owner clicks into Cloudflare's bare "There is nothing here yet" page.
// `gh pr checks --watch` cannot tell you when it is ready: the build runs centrally (blinkpages-platform
// tenant-deploy.yml), so this repo has no checks at all and `--watch` answers "no checks reported" at once.
//
// What it waits on, in order:
//   1. The GitHub Deployment the central build writes into THIS repo for the branch's pushed commit
//      (environment "preview"): in_progress → success | failure | error. It is the signal the editor's
//      drafts list waits on (blinkpages-editor src/worker/github.js deploymentStatus), and the only one
//      that proves THIS commit is live rather than an older build of the same draft.
//   2. The address itself, unauthenticated. A live preview answers 302 to the site login; an address with
//      nothing bound yet answers Cloudflare's 404 (x-preview-user-error) or the preview proxy's
//      "still building" 503 (X-Blink-Preview-State: building).
// Then it prints the address from the pull request's sticky "🔍 Open Preview" comment.
//
// Needs `gh`, signed in — the same as opening the pull request. No BlinkPages token, no secrets.
//
// REST ONLY. Every GitHub call here is `gh api <REST path>`: never `gh pr …`, `gh repo view` or `gh api graphql`.
// Those run on GitHub's GraphQL API, which the GitHub proxy in Claude Code cloud sessions refuses (HTTP 403
// "GitHub GraphQL is not available from Claude Code sessions"), while REST calls pass. A `gh pr view` here once
// turned that refusal into "couldn't find a pull request" on a draft whose pull request was open the whole time
// (canary, 2026-12-01). The repository comes from the tenant marker, else the git remote — never `gh repo view`.
// wait-deploy.test.mjs holds the invariant.
//
// The LIVE branch (the marker's github.branch, default `main`) has no preview; for it the script waits instead on
// the PRODUCTION Deployment of the branch's current head (environment "production", same verdict rules) and
// skips the pull request, the comment and the probe. See waitForLive below.
//
// CLI:
//   node .blinkpages/wait-deploy.mjs [<branch>] [--timeout <seconds>] [--json]
//     <branch>    the draft branch, or the live branch (default: the one checked out)
//     --timeout   how long to wait for the build, in seconds (default 600)
//     --json      print { url, branch, sha, pr, deployment, probe } instead of the bare address
//                 (live branch: { url, branch, sha, deployment, state })
//
// Exit codes for a DRAFT — each means something different to tell the owner:
//   0  live: stdout is the address to hand over
//   1  the build FAILED, or previews are switched off: there is no preview — do not send a link
//   2  timed out: the draft is saved but its preview is still building — re-run before sending a link
//   3  couldn't ask GitHub: no `gh`, not signed in, the API refused or couldn't be reached. It says NOTHING
//      about whether a pull request exists — don't open another one because of it.
//      The message ends with the one fallback check to use instead.
//   4  no open pull request: GitHub answered, and this branch has none (never opened, closed, or published)
//
// Exit codes for the LIVE branch:
//   0  the head commit is live: stdout is the live site's address (empty if the deploy didn't record one)
//   1  the production deploy FAILED: the message carries the owner-readable reason from the deploy status.
//      Relay it; the BlinkPages team is already alerted. Never push again or make an empty "redeploy" commit —
//      it rebuilds the same files and fails the same way. (The build log is private: never point anyone at it.)
//   2  timed out, and the message says which: the deploy is still running, or queued behind an earlier one
//      (re-run later) — or NO deploy started for the head commit, the one case to escalate to the BlinkPages team
//   3  couldn't ask GitHub — says nothing about whether the deploy worked; don't push because of it

import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { readTenantMarker } from "./auth.mjs";

const arg = (f) => { const i = process.argv.indexOf(f); return i > -1 ? process.argv[i + 1] : undefined; };
const has = (f) => process.argv.includes(f);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const firstLine = (s) => String(s || "").trim().split("\n")[0];
const short = (sha) => (sha ? String(sha).slice(0, 7) : "?");

export const EXIT = { LIVE: 0, FAILED: 1, TIMEOUT: 2, CANNOT_CHECK: 3, NO_PR: 4 };
const POLL_MS = 5000;
const PROGRESS_MS = 30000;
const PROBE_WINDOW_MS = 60000;
const PROBE_EVERY_MS = 3000;
const PROBE_REQUEST_MS = 10000;
// astro-site-ops scripts/branch-alias.mjs MAX_ALIAS — a longer slug gets a hash only the PR comment knows.
const MAX_ALIAS = 37;

const fail = (exitCode, msg) => Object.assign(new Error(msg), { exitCode });

// The real `gh`: stdout as a string. Any failure is thrown with gh's own words (the line naming the HTTP
// status when there is one), tagged `kind: GH_MISSING` when the binary isn't there, so the caller can say
// what actually went wrong. An empty result is an answer, never an error: that's how "no pull request" looks.
export const GH_MISSING = "gh-missing";
function ghCli(args) {
  try {
    return execFileSync("gh", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024 });
  } catch (e) {
    if (e && e.code === "ENOENT") throw Object.assign(new Error("`gh` (the GitHub CLI) isn't installed here"), { kind: GH_MISSING });
    const text = String((e && e.stderr) || (e && e.message) || e).trim();
    throw new Error(text.split("\n").find((l) => /HTTP \d{3}/.test(l)) || firstLine(text));
  }
}
const ghJson = (gh, args) => JSON.parse(gh(args) || "null");

// What a failed `gh` call means, in words an assistant can act on. Pure.
export function describeGhError(e) {
  if (e && e.kind === GH_MISSING) return "`gh` (the GitHub CLI) isn't installed here";
  const msg = String((e && e.message) || e || "unknown error");
  if (/HTTP 401|auth login|not logged in|authentication required/i.test(msg)) return `\`gh\` isn't signed in to GitHub here (${msg})`;
  if (/HTTP 403|graphql/i.test(msg)) return `the GitHub API refused the request (${msg})`;
  if (/HTTP 404|not found/i.test(msg)) return `GitHub says the repository isn't there or this login can't see it (${msg})`;
  if (/HTTP 5\d\d/.test(msg)) return `GitHub answered with a server error (${msg})`;
  return `couldn't reach GitHub (${msg})`;
}

// The one check to use when this script can't ask GitHub. Spelled out in the error itself, because the
// alternative an assistant invents — reloading the page until its new text shows — can never succeed:
// previews sit behind the site login, so every unauthenticated request gets the 302, never the page. Pure.
export function fallbackAdvice(url) {
  const addr = url || "the preview address (the pull request's \"🔍 Open Preview\" link)";
  return `If you need to answer without this script: request the headers of ${addr} without following redirects ` +
    `(\`curl -sI ${url || "<address>"}\`), at most every 30 seconds for about 5 minutes. A 302 to the site login means ` +
    "a preview is up — hand the address over and say the newest change can take a minute to show. A 503 " +
    "(x-blink-preview-state: building) means still building. A 404 means nothing is bound there yet; if it lasts " +
    "past a couple of minutes, check the branch name and that its pull request is open. Never fetch the page " +
    "looking for your change: it is behind the site login, so its text is never visible to you.";
}

// A failed GitHub call → "couldn't ask GitHub" (EXIT.CANNOT_CHECK), worded so it can't be read as "no pull request".
const cannotAsk = (e, what, url) => (e && e.exitCode !== undefined ? e : fail(EXIT.CANNOT_CHECK,
  `couldn't ${what}: ${describeGhError(e)}. That says nothing about whether a pull request exists — don't open ` +
  `another one because of it. ${fallbackAdvice(url)}`));

// owner/repo from a git remote URL — https, ssh (git@host:owner/repo.git) or the proxied form a cloud session
// uses (http://local_proxy@127.0.0.1:<port>/git/owner/repo): the last two path segments. Pure.
export function repoFromRemote(remote) {
  const s = String(remote || "").trim().replace(/\/+$/, "").replace(/\.git$/, "");
  if (!s) return null;
  let path = s;
  if (s.includes("://")) { try { path = new URL(s).pathname; } catch { return null; } }
  else path = s.replace(/^[^/:]+:/, "");
  const parts = path.split("/").filter(Boolean);
  if (parts.length < 2) return null;
  const [owner, repo] = parts.slice(-2);
  const ok = (x) => /^[A-Za-z0-9_.-]+$/.test(x);
  return ok(owner) && ok(repo) ? `${owner}/${repo}` : null;
}

// Branch → preview alias, for the fallback only (astro-site-ops scripts/branch-alias.mjs is canonical):
// ASCII-lowercase, every non-alphanumeric run → "-", trimmed. An empty slug becomes `pr-<n>`, as the
// deploy does; an over-budget one returns null, because only the PR comment knows its hashed form. Pure.
export function aliasFor(branch, prNumber) {
  const s = String(branch == null ? "" : branch)
    .replace(/[A-Z]/g, (c) => c.toLowerCase())
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+/, "")
    .replace(/-+$/, "");
  if (!s) return prNumber ? `pr-${prNumber}` : null;
  return s.length <= MAX_ALIAS ? s : null;
}

// The "🔍 Open Preview" address in the sticky comment: the first https URL whose host is
// `<alias>--<tenantId>.<previewBase>`. Matches a markdown link or an HTML anchor alike. Pure.
export function previewUrlFromComment(body, { tenantId, previewBase = "blinkpages.dev" } = {}) {
  const suffix = `.${previewBase}`;
  for (const m of String(body || "").matchAll(/https:\/\/[^\s)"'<>\]]+/g)) {
    let u; try { u = new URL(m[0]); } catch { continue; }
    if (!u.hostname.endsWith(suffix)) continue;
    const label = u.hostname.slice(0, -suffix.length);
    const i = label.indexOf("--");
    if (label.includes(".") || i < 1) continue;
    if (tenantId && label.slice(i + 2) !== tenantId) continue;
    return u.origin;
  }
  return null;
}

const at = (x) => Date.parse((x && x.created_at) || "") || 0;

// The branch's pull request, from REST `pulls?head=…&state=all`. An open one wins wherever it sits in the list:
// branch names get reused (a demo reset, a draft reopened as new), so a head often has closed pull requests
// beside the open one. With none open, the newest says why there's no preview.
// → { number, state: "open" | "closed" | "merged", url } or null. Pure.
export function pickPullRequest(list) {
  const prs = (Array.isArray(list) ? list : []).filter((p) => p && p.number)
    .sort((a, b) => at(b) - at(a) || b.number - a.number);
  const p = prs.find((x) => x.state === "open") || prs[0];
  if (!p) return null;
  return { number: p.number, state: p.state === "open" ? "open" : p.merged_at ? "merged" : "closed", url: p.html_url || null };
}

// The newest deployment of a list. GitHub returns newest first, but don't lean on it: a re-deploy of the
// same commit makes a NEW deployment, and if that one is still building we are pending, not done. Pure.
export function newestDeployment(list) {
  return (Array.isArray(list) ? list : [])
    .filter((d) => d && d.id)
    .sort((a, b) => at(b) - at(a) || b.id - a.id)[0] || null;
}

// A deployment's statuses → { state, description, logUrl }. A terminal success/failure/error outranks a
// later `inactive`: every draft shares the one "preview" environment, so GitHub marks this deploy inactive
// the moment ANOTHER draft's preview succeeds — that says nothing about whether this one worked. Pure.
export function deploymentVerdict(statuses) {
  const sts = (Array.isArray(statuses) ? statuses : []).slice().sort((a, b) => at(b) - at(a) || b.id - a.id);
  const s = sts.find((x) => x.state === "success" || x.state === "failure" || x.state === "error") || sts[0];
  return {
    state: (s && s.state) || "pending", description: (s && s.description) || null, logUrl: (s && s.log_url) || null,
    // The live site's address, for the live branch's report (production statuses carry it). Absent when unset.
    ...(s && s.environment_url ? { url: s.environment_url } : {}),
  };
}

// What an unauthenticated GET of the preview address says. `headers` is a Headers or a plain object. Pure.
//   live      2xx/3xx — a bound preview answers 302 to the site login
//   building  nothing is bound to the address yet (Cloudflare's 404, or the proxy's 503 building page)
//   refused   403 — previews are switched off for this site
//   error     anything else
export function classifyProbe(status, headers) {
  const h = (k) => String((headers && (typeof headers.get === "function" ? headers.get(k) : headers[k])) || "");
  if (status === 404 && h("x-preview-user-error")) return "building";
  if (status === 503 && /building/i.test(h("x-blink-preview-state"))) return "building";
  if (status >= 200 && status < 400) return "live";
  if (status === 403) return "refused";
  return "error";
}

// How your local head relates to GitHub's head of the same branch, asked over REST compare
// (base = GitHub's, head = yours). The common case is NOT a problem: right after a push, BlinkPages merges
// the live site into the draft (blinkpages[bot] "Merge branch 'main' into draft-…"), so GitHub's head
// moves past yours while containing it. A bare "GitHub has a different version" there sent an agent off
// to check whether its change had landed (canary, 2026-12-01).
//   "included"  GitHub's head contains your commit ("behind"/"identical")
//   "unpushed"  GitHub's branch lacks it: never pushed (compare 404s on an unknown sha) or only elsewhere ("ahead")
//   "diverged"  both sides have commits the other lacks
//   "unknown"   the compare call failed for another reason
function relateLocal(gh, nwo, remoteSha, localSha) {
  try {
    const st = gh(["api", `repos/${nwo}/compare/${remoteSha}...${localSha}`, "--jq", ".status"]).trim();
    if (st === "behind" || st === "identical") return "included";
    if (st === "diverged") return "diverged";
    return "unpushed";
  } catch (e) {
    return /HTTP 404|not found|no commit found/i.test(String((e && e.message) || e)) ? "unpushed" : "unknown";
  }
}

// The one line to log for that relation — or null when there is nothing worth saying. Pure.
export function localNote(relation, { branch, sha, localSha }) {
  const mine = short(localSha), theirs = short(sha);
  if (relation === "included") {
    return `note: GitHub's ${branch} (${theirs}) already contains your commit ${mine}, with newer commits on top — ` +
      "usually BlinkPages bringing the draft up to date with the live site right after a push. Your change is in " +
      "this build: nothing to push or check.";
  }
  if (relation === "unpushed") return `note: your local ${branch} (${mine}) has commits GitHub doesn't — push first if they should be in the preview`;
  if (relation === "diverged") return `note: your local ${branch} (${mine}) and GitHub's (${theirs}) have diverged — pull, then push, if your latest commit should be in the preview`;
  return `note: your local ${branch} is at ${mine} and GitHub's at ${theirs} — if you haven't pushed your latest commit, push it first`;
}

// Wait until `branch`'s preview is built and answering; resolve { url, branch, sha, pr, deployment, probe }.
// Throws an Error carrying `exitCode` (EXIT.*) otherwise. Every side effect is injectable for the tests.
export async function waitForPreview({
  branch, timeoutMs = 600000, localSha = null, marker,
  gh = ghCli, gitImpl = git, fetchImpl = globalThis.fetch, sleepImpl = sleep, now = Date.now,
  log = (s) => process.stderr.write(s + "\n"),
} = {}) {
  const cfg = marker || readTenantMarker().cfg;
  const gcfg = cfg.github || {};
  const previewBase = cfg.previewBase || "blinkpages.dev";
  if (!branch) throw fail(EXIT.CANNOT_CHECK, "no branch given and none is checked out — pass the draft branch name");
  if (branch === (gcfg.branch || "main")) {
    throw fail(EXIT.CANNOT_CHECK, `${branch} is the live branch — it has no preview. This checks draft branches only.`);
  }
  // Where the preview will be, for the fallback advice (the sticky comment, read later, is authoritative).
  const guessAlias = aliasFor(branch);
  const guessUrl = guessAlias && cfg.tenantId ? `https://${guessAlias}--${cfg.tenantId}.${previewBase}` : null;

  const nwo = gcfg.owner && gcfg.repo ? `${gcfg.owner}/${gcfg.repo}` : repoFromRemote(gitImpl(["remote", "get-url", "origin"]));
  if (!nwo) {
    throw fail(EXIT.CANNOT_CHECK, "couldn't tell which GitHub repository this is (the tenant marker has no github " +
      `owner/repo and the origin remote doesn't name one). ${fallbackAdvice(guessUrl)}`);
  }

  // The open pull request is what makes a preview exist at all. An empty list is GitHub ANSWERING "none";
  // a thrown call is GitHub not answering — the two must never share a message (or an exit code).
  let pr;
  try {
    const head = encodeURIComponent(`${nwo.split("/")[0]}:${branch}`);
    pr = pickPullRequest(ghJson(gh, ["api", `repos/${nwo}/pulls?head=${head}&state=all&per_page=30`]));
  } catch (e) {
    throw cannotAsk(e, `look up the pull request for ${branch}`, guessUrl);
  }
  if (!pr) {
    throw fail(EXIT.NO_PR, `GitHub has no pull request for ${branch}, so it has no preview. Open one (the guide's ` +
      "draft recipe), or ask the owner to press Create PR — and push the branch first if you haven't.");
  }
  if (pr.state !== "open") {
    throw fail(EXIT.NO_PR, `the pull request for ${branch} (#${pr.number}) is ${pr.state} — only an open pull request has a preview. ` +
      (pr.state === "merged" ? "A merged draft is already published: the change is on the live site." : "Reopen it if the owner wants that draft back, or open a new one."));
  }

  // 1. The Deployment for the branch's pushed head. Re-read the head every poll: a later push supersedes
  //    the commit we started on, and the build that matters is the newest one.
  const ref = branch.split("/").map(encodeURIComponent).join("/");
  const started = now();
  let sha = null, depId = null, verdict = { state: "waiting" }, ghErrors = 0, lastProgress = started, warnedLocal = false;
  for (;;) {
    try {
      const head = gh(["api", `repos/${nwo}/git/ref/heads/${ref}`, "--jq", ".object.sha"]).trim();
      if (head && head !== sha) {
        if (sha) log(`a newer commit (${short(head)}) landed on ${branch} — usually BlinkPages bringing the draft up to date with the live site; waiting for that build instead`);
        sha = head;
        depId = null;
      }
      if (localSha && !warnedLocal && localSha !== sha) {
        const note = localNote(relateLocal(gh, nwo, sha, localSha), { branch, sha, localSha });
        if (note) log(note);
        warnedLocal = true;
      }
      const dep = newestDeployment(ghJson(gh, ["api", `repos/${nwo}/deployments?sha=${sha}&environment=preview&per_page=20`]));
      if (dep) {
        depId = dep.id;
        verdict = deploymentVerdict(ghJson(gh, ["api", `repos/${nwo}/deployments/${dep.id}/statuses?per_page=10`]));
      } else {
        verdict = { state: "waiting" };
      }
      ghErrors = 0;
    } catch (e) {
      if (e.exitCode !== undefined) throw e;
      if (++ghErrors >= 5) throw cannotAsk(e, "read the preview's build status from GitHub", guessUrl);
    }
    if (verdict.state === "success") break;
    if (verdict.state === "failure" || verdict.state === "error") {
      throw fail(EXIT.FAILED, `the preview build for ${short(sha)} failed${verdict.description ? ` (${verdict.description})` : ""} — ` +
        `there is no preview to send. Fix the draft and push again.${verdict.logUrl ? ` Build log: ${verdict.logUrl}` : ""}`);
    }
    const elapsed = Math.round((now() - started) / 1000);
    if (now() - started >= timeoutMs) {
      throw fail(EXIT.TIMEOUT, verdict.state === "waiting"
        ? `no preview build has started for ${short(sha)} after ${elapsed}s — BlinkPages may not have picked the pull request up. ` +
          `Check it at ${pr.url}; don't send the owner a preview address yet.`
        : `the preview build for ${short(sha)} is still running after ${elapsed}s (${verdict.state}) — the draft is saved, ` +
          "but don't send the address yet. Re-run this in a few minutes.");
    }
    if (now() - lastProgress >= PROGRESS_MS) {
      log(verdict.state === "waiting"
        ? `waiting for the preview build of ${short(sha)} to start… (${elapsed}s)`
        : `preview build of ${short(sha)} is ${verdict.state}… (${elapsed}s)`);
      lastProgress = now();
    }
    await sleepImpl(POLL_MS);
  }

  // 2. The address: the sticky comment's link, else the computed alias (short branch names only).
  let url = null;
  try {
    const bodies = gh(["api", "--paginate", `repos/${nwo}/issues/${pr.number}/comments?per_page=100`,
      "--jq", '.[] | select(.body | contains("pr-preview-summary")) | .body']);
    url = previewUrlFromComment(bodies, { tenantId: cfg.tenantId, previewBase });
  } catch { /* fall back to the computed address */ }
  if (!url) {
    const alias = aliasFor(branch, pr.number);
    if (alias && cfg.tenantId) url = `https://${alias}--${cfg.tenantId}.${previewBase}`;
  }
  if (!url) {
    throw fail(EXIT.CANNOT_CHECK, `the preview is built, but its address couldn't be read — send the owner the pull request instead: ${pr.url}`);
  }

  // 3. Prove the address answers. A just-bound alias can lag the Deployment by a few seconds.
  const probeDeadline = now() + PROBE_WINDOW_MS;
  let probe, status = null;
  for (;;) {
    try {
      const signal = typeof AbortSignal !== "undefined" && AbortSignal.timeout ? AbortSignal.timeout(PROBE_REQUEST_MS) : undefined;
      const r = await fetchImpl(url, { method: "GET", redirect: "manual", signal });
      status = r.status;
      probe = classifyProbe(r.status, r.headers);
      try { if (r.body && r.body.cancel) await r.body.cancel(); } catch { /* nothing to release */ }
    } catch {
      probe = "unreachable";
    }
    if (probe === "live") break;
    if (probe === "unreachable") {
      log(`couldn't reach ${url} from here to double-check it — the build itself reported success`);
      break;
    }
    if (probe === "refused") {
      throw fail(EXIT.FAILED, `${url} answered 403 — previews are switched off for this site. Don't send the link; check with the BlinkPages team.`);
    }
    if (now() >= probeDeadline) {
      throw fail(EXIT.TIMEOUT, `the build finished but ${url} isn't answering yet (HTTP ${status}) — wait a minute and re-run before sending it.`);
    }
    await sleepImpl(PROBE_EVERY_MS);
  }
  return { url, branch, sha, pr: pr.number, deployment: depId, probe };
}

// ── the live branch ──────────────────────────────────────────────────────────────────────────────────
// A change that reaches the live branch is published by the central production deploy, which writes a
// GitHub Deployment (environment "production") into this repo for the commit it built, and finishes it with
// a status whose description is, on failure, a plain-language reason written for the owner. Before this mode
// existed the script refused the live branch, and an assistant with no way to see a failed production deploy
// pushed two empty "redeploy" commits and blamed GitHub (cascade-partners.com, 2026-12): every one of those
// rebuilt the same files and failed the same way. The platform alarms the BlinkPages team on every failed
// production deploy, so the only useful moves are: relay the reason, and never push again to "retry".

// The status description, as words for the owner. A success description ("central deploy success · template=…")
// and the old generic "central deploy failure" are bookkeeping, not a reason, so they read as unknown. Pure.
export function ownerReason(description) {
  const d = String(description || "").trim();
  if (!d || /^central deploy\b/i.test(d)) return null;
  return d;
}

// The message for a failed production deploy: the reason, then what to do and what never to do. It never
// names the build log: that lives in BlinkPages' private repository, which the owner cannot open. Pure.
// A reason the platform marks as its own ("…team has been alerted.", ADR-130) can't be fixed from this repo;
// neither can one the platform says it fixes automatically. Anything else (a build error in a named file, a bad
// redirect line) is the site's to fix. Pure.
export const teamSideReason = (reason) =>
  !reason || /BlinkPages team has been alerted|on BlinkPages' side|fix(?:ed|es)? automatically|automatically fix/i.test(reason);

export function liveFailureMessage({ branch, sha, description }) {
  const reason = ownerReason(description);
  const said = reason || "the site couldn't be built or published (no reason was recorded)";
  const auto = /fix(?:ed|es)? automatically|automatically fix/i.test(reason || "");
  if (!teamSideReason(reason)) {
    return [
      `PRODUCTION DID NOT UPDATE: the live site's deploy of ${branch} at ${short(sha)} failed.`,
      `Reason: ${said}`,
      "This is in the site's own files, so it can be fixed from here. Fix the cause the reason names (as a draft, " +
        "per the draft rules, unless the owner says to fix the live site directly); the live site updates as soon as a " +
        "change builds. The BlinkPages team is alerted too, but don't wait on them for this.",
      "Do NOT make an empty \"redeploy\" commit or push again without a fix: it rebuilds the same files and fails the same way.",
      "Tell the owner, in plain words: their change has not gone live yet, why (the reason above, without jargon), and what you'll change to fix it.",
    ].join("\n");
  }
  return [
    `PRODUCTION DID NOT UPDATE: the live site's deploy of ${branch} at ${short(sha)} failed.`,
    `Reason: ${said}`,
    "The BlinkPages team is alerted automatically about every failed live deploy — you don't need to escalate it.",
    "Do NOT push again and do NOT make an empty \"redeploy\" commit: it rebuilds the same files and fails the same way.",
    "Tell the owner, in plain words: their change has not gone live yet, and why (the reason above, without jargon). " +
      (auto ? "Say that, as the reason says, it gets fixed automatically on the next deploy, and " : "Say that ") +
      "the BlinkPages team has already been alerted and is on it.",
  ].join("\n");
}

// The message for a live deploy that hasn't finished by the timeout. `earlier` is the newest production
// deployment of ANY commit when none exists for this one — { sha, state } — or null. Pure.
//   - this commit's deploy is running          → on its way; re-run
//   - an earlier commit's deploy is still running → deploys run one at a time, this one is queued; re-run
//   - no deploy at all for this commit          → the one case to escalate: deploys may not be starting
export function liveTimeoutMessage({ branch, sha, verdict, elapsed, earlier }) {
  const dont = "Don't push again or make an empty \"redeploy\" commit.";
  if (verdict.state !== "waiting") {
    return `the live deploy of ${short(sha)} is still running after ${elapsed}s (${verdict.state}). The change is saved; ` +
      `tell the owner it is on its way, and re-run this in a few minutes before saying it is live. ${dont}`;
  }
  if (earlier && earlier.sha && earlier.sha !== sha && !/^(success|failure|error|inactive)$/.test(earlier.state)) {
    return `no deploy has started for ${short(sha)} after ${elapsed}s, but an earlier one (${short(earlier.sha)}) is still ` +
      `running (${earlier.state}) — live deploys run one at a time, so this one starts after it. The change is saved; ` +
      `tell the owner it is on its way, and re-run this in a few minutes. ${dont}`;
  }
  return `NO DEPLOY STARTED for ${branch} at ${short(sha)} after ${elapsed}s. A change on the live branch normally starts ` +
    "deploying within a minute, so this needs the BlinkPages team to look: tell the owner their change is saved but " +
    `has not gone live, and that the BlinkPages team needs to check why it didn't start. ${dont} ` +
    "It would not start one either if deploys aren't being triggered.";
}

// Notes on how your local live branch relates to GitHub's. A local commit GitHub lacks is NOT being deployed,
// whatever this reports — the one way to see "live" while your change is not. Pure.
export function liveLocalNote(relation, { branch, sha, localSha }) {
  const mine = short(localSha), theirs = short(sha);
  if (relation === "included") return `note: GitHub's ${branch} (${theirs}) already contains your local ${branch} (${mine}) — this deploy includes it.`;
  if (relation === "unpushed") return `note: your local ${branch} (${mine}) has commits GitHub doesn't — they are NOT being deployed. They only go live once pushed, and the live branch takes a push only with the owner's say-so.`;
  if (relation === "diverged") return `note: your local ${branch} (${mine}) and GitHub's (${theirs}) have diverged — your local-only commits are NOT being deployed.`;
  return `note: your local ${branch} is at ${mine} and GitHub's at ${theirs} — anything you haven't pushed is not being deployed.`;
}

// Wait until the live branch's current head is deployed to production; resolve { url, branch, sha, deployment,
// state }. Throws an Error carrying `exitCode` (EXIT.*) otherwise. Every side effect is injectable for the tests.
export async function waitForLive({
  branch, timeoutMs = 600000, localSha = null, marker,
  gh = ghCli, gitImpl = git, sleepImpl = sleep, now = Date.now,
  log = (s) => process.stderr.write(s + "\n"),
} = {}) {
  const cfg = marker || readTenantMarker().cfg;
  const gcfg = cfg.github || {};
  const nwo = gcfg.owner && gcfg.repo ? `${gcfg.owner}/${gcfg.repo}` : repoFromRemote(gitImpl(["remote", "get-url", "origin"]));
  if (!nwo) {
    throw fail(EXIT.CANNOT_CHECK, "couldn't tell which GitHub repository this is (the tenant marker has no github " +
      "owner/repo and the origin remote doesn't name one), so the live deploy can't be checked. Don't push again because of it.");
  }
  const cantAsk = (e) => (e && e.exitCode !== undefined ? e : fail(EXIT.CANNOT_CHECK,
    `couldn't read the live deploy's status from GitHub: ${describeGhError(e)}. That says nothing about whether it ` +
    "worked — don't push again or make an empty commit because of it. Tell the owner you couldn't confirm it from here."));

  const ref = branch.split("/").map(encodeURIComponent).join("/");
  const started = now();
  let sha = null, depId = null, verdict = { state: "waiting" }, ghErrors = 0, lastProgress = started, warnedLocal = false;
  for (;;) {
    try {
      const head = gh(["api", `repos/${nwo}/git/ref/heads/${ref}`, "--jq", ".object.sha"]).trim();
      if (head && head !== sha) {
        if (sha) log(`a newer commit (${short(head)}) landed on ${branch} — waiting for its deploy instead`);
        sha = head;
        depId = null;
      }
      if (localSha && !warnedLocal && localSha !== sha) {
        log(liveLocalNote(relateLocal(gh, nwo, sha, localSha), { branch, sha, localSha }));
        warnedLocal = true;
      }
      const dep = newestDeployment(ghJson(gh, ["api", `repos/${nwo}/deployments?sha=${sha}&environment=production&per_page=20`]));
      if (dep) {
        depId = dep.id;
        verdict = deploymentVerdict(ghJson(gh, ["api", `repos/${nwo}/deployments/${dep.id}/statuses?per_page=10`]));
      } else {
        verdict = { state: "waiting" };
      }
      ghErrors = 0;
    } catch (e) {
      if (e.exitCode !== undefined) throw e;
      if (++ghErrors >= 5) throw cantAsk(e);
    }
    if (verdict.state === "success") {
      log(`live: ${branch} at ${short(sha)} is deployed to production${verdict.url ? ` — ${verdict.url}` : ""}`);
      return { url: verdict.url || null, branch, sha, deployment: depId, state: "success" };
    }
    if (verdict.state === "failure" || verdict.state === "error") {
      throw Object.assign(fail(EXIT.FAILED, liveFailureMessage({ branch, sha, description: verdict.description })),
        { reason: ownerReason(verdict.description) });
    }
    const elapsed = Math.round((now() - started) / 1000);
    if (now() - started >= timeoutMs) {
      // No deployment for this commit: is an earlier one still holding the queue? One best-effort call.
      let earlier = null;
      if (verdict.state === "waiting") {
        try {
          const last = newestDeployment(ghJson(gh, ["api", `repos/${nwo}/deployments?environment=production&per_page=5`]));
          if (last) earlier = { sha: last.sha, state: deploymentVerdict(ghJson(gh, ["api", `repos/${nwo}/deployments/${last.id}/statuses?per_page=10`])).state };
        } catch { /* say "no deploy started" — the conservative reading */ }
      }
      throw fail(EXIT.TIMEOUT, liveTimeoutMessage({ branch, sha, verdict, elapsed, earlier }));
    }
    if (now() - lastProgress >= PROGRESS_MS) {
      log(verdict.state === "waiting"
        ? `waiting for the live deploy of ${short(sha)} to start… (${elapsed}s)`
        : `live deploy of ${short(sha)} is ${verdict.state}… (${elapsed}s)`);
      lastProgress = now();
    }
    await sleepImpl(POLL_MS);
  }
}

// The live branch goes to waitForLive, every other branch to waitForPreview (unchanged). The marker is read once.
export async function waitForDeploy(opts = {}) {
  const marker = opts.marker || readTenantMarker().cfg;
  const live = (marker.github || {}).branch || "main";
  return opts.branch && opts.branch === live ? waitForLive({ ...opts, marker }) : waitForPreview({ ...opts, marker });
}

function git(args) {
  try { return execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim(); }
  catch { return null; }
}

async function main() {
  const rest = process.argv.slice(2);
  const branchArg = rest.find((a, i) => !a.startsWith("--") && rest[i - 1] !== "--timeout");
  const checkedOut = git(["rev-parse", "--abbrev-ref", "HEAD"]);
  const branch = branchArg || (checkedOut && checkedOut !== "HEAD" ? checkedOut : null);
  const timeoutMs = Math.max(1, Number(arg("--timeout")) || 600) * 1000;
  const res = await waitForDeploy({ branch, timeoutMs, localSha: branch ? git(["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]) : null });
  if (has("--json")) console.log(JSON.stringify(res, null, 2));
  else if (res.url) console.log(res.url);
}

// Resolve both sides to real filesystem paths so this works even if the bundle is reached through a
// symlink: otherwise import.meta.url (real target) never equals file://<symlink argv[1]>. (The bundle is
// committed, not symlinked, into tenant repos — kept for safety / parity with the operator scripts.)
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    process.stderr.write(String((e && e.message) || e) + "\n");
    // Anything unexpected (no tenant marker, a crash) is "could not check" — never "the build failed".
    process.exit(e && e.exitCode !== undefined ? e.exitCode : EXIT.CANNOT_CHECK);
  });
}
