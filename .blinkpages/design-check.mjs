#!/usr/bin/env node
// design-check.mjs: did this change put DESIGN.md and the site's tokens out of step? (the owner's brand files)
//
// DESIGN.md, at the repo root, describes the site's design system. src/styles/tokens.css is what the site
// paints with. DESIGN.md's front matter restates the token values (Google's design.md format), and
// design-drift.mjs beside this file says where the two disagree. It is a byte-identical copy of the editor's
// compose/design-drift.mjs, the same check the site's design-system page and the console show (the
// platform's design-drift-lockstep test holds the copies equal).
//
// What it compares: DESIGN.md and tokens.css in the WORKING TREE (uncommitted work counts) against the same
// two files at the base (default: where this branch left origin/<live>). Only what the change made wrong fails:
//   - DESIGN.md's front matter no longer reads, while the base's did;
//   - an entry (colors.ink, typography.h1.fontSize, …) is out of step with tokens.css, and wasn't at the base.
// Reported, never a failure: what the base already had out of step, entries removed from the front matter,
// `# = --token` names dropped from an entry's note (without one, an entry whose token has another name is no
// longer compared), and --color-* tokens DESIGN.md stopped listing or doesn't list yet. The output is plain
// words an AI can pass on to an owner.
//
// "Out of step at the base" is by entry, not by wording: an entry that was already out of step and still is
// (with other values) is not this change's. A base without both files had nothing to compare, so everything
// out of step in a new DESIGN.md, or against a new tokens.css, counts as this change's.
//
// Usage, from the site repo's root:
//   node .blinkpages/design-check.mjs [--base <ref>] [--json]
//     --base  what to compare with (default: where this branch left origin/<live>, their merge-base, as
//             voice-check.mjs counts "added"; the live branch is the tenant marker's github.branch, else the
//             remote's default branch, else main, as voice-check.mjs finds it)
//     --json  { status, live, base, design, tokens, introduced, preExisting, fixed, removed, unpinned, undocumented,
//             notes, message }
//
// Exit: 0 no DESIGN.md, or nothing new is wrong · 1 DESIGN.md's front matter no longer reads (while the base's
// did), the change put DESIGN.md and tokens.css out of step, or it added an unquoted hex value (which reads as
// nothing) · 2 couldn't check (not a git repo, a bad --base).
// No dependencies. No network: it reads local git only, so `git fetch origin` first.

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseDesignMd, designDrift, tokenValues } from "./design-drift.mjs";

export const EXIT = { CLEAN: 0, OUT_OF_STEP: 1, CANNOT_CHECK: 2 };
export const DESIGN_PATH = "DESIGN.md";
// The one place every reader looks (the console's design manifest, the migrate gate, the design-system page).
export const TOKENS_PATH = "src/styles/tokens.css";

function makeGit(root) {
  return (args) => {
    try { return execFileSync("git", ["-C", root, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 256 * 1024 * 1024 }); }
    catch { return null; }
  };
}
const short = (sha) => String(sha).slice(0, 7);
const resolves = (git, ref) => (git(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]) || "").trim();

// The live branch: the tenant marker's github.branch, else the remote's default branch, else main. The same
// lookup as voice-check.mjs's liveBranch (each script stays runnable on its own).
export function liveBranch(root, git = makeGit(root)) {
  const dir = join(root, ".migrate-to-astro");
  try {
    const markers = existsSync(dir) ? readdirSync(dir).filter((f) => /^tenant\..+\.json$/.test(f)) : [];
    if (markers.length === 1) {
      const b = (JSON.parse(readFileSync(join(dir, markers[0]), "utf8")).github || {}).branch;
      if (typeof b === "string" && b.trim()) return b.trim();
    }
  } catch { /* an unreadable marker: fall through */ }
  const head = (git(["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"]) || "").trim();
  if (head.startsWith("origin/") && head.length > "origin/".length) return head.slice("origin/".length);
  return "main";
}

// What to compare with: --base, else where this branch left origin/<live> (their merge-base, as voice-check.mjs
// counts "added"), else the same against the local <live>, else the last commit (each fallback says so in a
// note). The merge-base, not the live tip: a draft started before the live branch fixed something out of step
// still carries it, and that is not this change's doing.
export function resolveBase(live, baseOpt, git) {
  if (baseOpt) {
    const sha = resolves(git, baseOpt);
    return sha ? { sha, label: baseOpt, notes: [] } : { error: `--base ${baseOpt} is not a commit in this repository` };
  }
  const left = (ref, tip) => {
    const mb = (git(["merge-base", "HEAD", tip]) || "").trim();
    return mb && mb !== tip ? { sha: mb, label: `where this branch left ${ref} (${short(mb)})` } : { sha: tip, label: `${ref} (${short(tip)})` };
  };
  const remote = `origin/${live}`;
  let sha = resolves(git, remote);
  if (sha) return { ...left(remote, sha), notes: [] };
  sha = resolves(git, live);
  if (sha) return { ...left(live, sha), notes: [`couldn't read ${remote} (run \`git fetch origin\`), so this compared with your local ${live} branch, which may be older than the live site`] };
  sha = resolves(git, "HEAD");
  if (sha) return { sha, label: `HEAD (${short(sha)})`, notes: [`there's no ${remote} or ${live} branch to compare with, so this compared with your last commit: only uncommitted changes count as this change's`] };
  return { error: "this repository has no commits to compare with" };
}

// A file as the working tree has it, or null.
function readWorking(root, rel) {
  const f = join(root, rel);
  try { return statSync(f).isFile() ? readFileSync(f, "utf8") : null; } catch { return null; }
}
// A file as the base has it, or null.
function readAt(git, sha, rel) {
  return git(["cat-file", "-e", `${sha}:${rel}`]) === null ? null : git(["show", `${sha}:${rel}`]);
}

// The entry a drift line is about: its first word (colors.ink, typography.h1.fontSize). DESIGN.md's keys
// never hold a space, so the first word is the whole entry.
export const entryOf = (line) => String(line).split(" ")[0];

// A drift line in plain words, with what to do about it. `t` is the tokens file's path.
export function explain(line, t = TOKENS_PATH) {
  const s = String(line);
  let m;
  if ((m = /^(colors\.\S+) \((.*)\) has no (.*) and matches no color token's value$/.exec(s)))
    return `DESIGN.md lists ${m[1]} as ${m[2]}, but ${t} has no ${m[3]}, and no color token has that value. If the color is gone, remove the entry from DESIGN.md; if it's new, add its token to ${t}; if its token has another name, name it on the entry's line (\`# = --the-token\`).`;
  if ((m = /^(\S+) has no (.*) in tokens\.css$/.exec(s)))
    return `DESIGN.md lists ${m[1]}, but ${t} has no ${m[2]}. If it's gone, remove the entry from DESIGN.md; if it's new, add its token to ${t}; if its token has another name, name it on the entry's line (\`# = --the-token\`).`;
  if ((m = /^(typography\.\S+\.fontWeight) (\S+) is not 400, 700 or one of the site's weights \((.*)\)$/.exec(s)))
    return `DESIGN.md gives ${m[1]} as ${m[2]}, which isn't 400, 700 or one of the weights in ${t} (${m[3]}). Use one of those, or add the weight to ${t}.`;
  if ((m = /^(typography\.\S+\.fontFamily) (.*) heads no --font-\* stack \((.*)\)$/.exec(s)))
    return `DESIGN.md gives ${m[1]} as ${m[2]}, but no --font-* token in ${t} starts with that font (${m[3]}). Make the two name the same font.`;
  if ((m = /^(\S+) is (.*), (--[\w-]+) is (.*)$/s.exec(s)))
    return `DESIGN.md says ${m[1]} is ${m[2]}, but ${m[3]} in ${t} is ${m[4]}. Change whichever one is wrong so both say the same. When a value changes, change it in both files, in the same commit.`;
  return s;
}

// Entries in the base's front matter that the working tree's no longer has. A whole group that went (a type
// level, a section) is one line; `entries` counts what it held (0 for a single entry). An entry whose value
// now reads as nothing is gone too (`noValue`): an unquoted `ink: #1a1a1a` parses as an empty group, because
// the `#` starts a comment, and nothing compares it any more.
export function removedEntries(base, work, prefix = "") {
  const out = [];
  const leaves = (v) => (v instanceof Map ? [...v.values()].reduce((n, x) => n + (x instanceof Map ? leaves(x) : 1), 0) : 1);
  for (const [k, v] of base) {
    const path = prefix ? `${prefix}.${k}` : k;
    if (!work.has(k)) { out.push({ path, entries: v instanceof Map ? leaves(v) : 0 }); continue; }
    const w = work.get(k);
    if (!(v instanceof Map) && w instanceof Map && !w.size) { out.push({ path, entries: 0, noValue: true }); continue; }
    if (v instanceof Map && w instanceof Map) out.push(...removedEntries(v, w, path));
  }
  return out;
}

// Front-matter lines whose value is an unquoted hex (`ink: #1a1a1a`). The `#` starts a comment, so the entry
// reads as nothing and is never compared: silently, which is why a new one fails. Trimmed lines, so the same
// line at the base matches.
export function unquotedHex(src) {
  const lines = String(src ?? "").replace(/\r\n?/g, "\n").split("\n");
  if ((lines[0] || "").trim() !== "---") return [];
  const out = [];
  for (let i = 1; i < lines.length && lines[i].trim() !== "---"; i++) {
    if (/^\s*[\w.-]+:\s*#[0-9a-fA-F]{3,8}\b/.test(lines[i])) out.push(lines[i].trim());
  }
  return out;
}

// An entry's `# = --token` (or `# --token`) name, the way design-drift.mjs reads it.
const pinOf = (leaf) => (/^=?\s*(--[\w-]+)/.exec(String((leaf && leaf.comment) || "").trim()) || [])[1] || null;

// Entries still in the front matter whose note named a token at the base and no longer names it (or names
// another). Only tokens the working tree's tokens file has: a name it doesn't have never steered the check.
export function droppedPins(base, work, tokens, prefix = "") {
  const out = [];
  for (const [k, v] of base) {
    const path = prefix ? `${prefix}.${k}` : k;
    if (!work.has(k)) continue;
    const w = work.get(k);
    if (v instanceof Map) { if (w instanceof Map) out.push(...droppedPins(v, w, tokens, path)); continue; }
    const pin = pinOf(v);
    if (!pin || w instanceof Map || !tokens.has(pin)) continue;
    const now = pinOf(w);
    if (now !== pin) out.push({ path, token: pin, now });
  }
  return out;
}

// The whole check. Returns a result object; render() turns it into text, main() into an exit code.
export function designCheck({ cwd: cwdIn = process.cwd(), base: baseOpt = null, tokensPath = TOKENS_PATH } = {}) {
  const cwd = realpathSync(cwdIn);
  const result = {
    status: "checked", live: null, base: null,
    design: { path: DESIGN_PATH, present: false, atBase: false },
    tokens: { path: tokensPath, present: false, atBase: false },
    introduced: [], preExisting: [], fixed: [], removed: [], unpinned: [], undocumented: [], notes: [], message: null,
  };
  const top = (() => { try { return execFileSync("git", ["-C", cwd, "rev-parse", "--show-toplevel"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim(); } catch { return null; } })();
  if (!top) return { ...result, status: "cannot-check", message: "Not inside a git repository: run this from the site's repository." };
  const git = makeGit(top);
  const live = liveBranch(top, git);
  result.live = live;

  const b = resolveBase(live, baseOpt, git);
  if (b.error && baseOpt) return { ...result, status: "cannot-check", message: b.error };
  const workDesign = readWorking(top, DESIGN_PATH);
  const workTokens = readWorking(top, tokensPath);
  result.design.present = workDesign != null;
  result.tokens.present = workTokens != null;
  const baseDesign = b.error ? null : readAt(git, b.sha, DESIGN_PATH);
  const baseTokens = b.error ? null : readAt(git, b.sha, tokensPath);
  result.design.atBase = baseDesign != null;
  result.tokens.atBase = baseTokens != null;
  if (!b.error) { result.base = b.label; result.notes.push(...b.notes); }

  if (workDesign == null) {
    if (baseDesign != null) result.notes.push(`DESIGN.md is on ${b.label} but not in your working tree. If removing it wasn't meant, bring it back: git checkout ${b.sha} -- DESIGN.md`);
    return { ...result, status: "no-design", message: "No DESIGN.md on this site: nothing to check." };
  }
  if (b.error) return { ...result, status: "cannot-check", message: b.error };

  const work = parseDesignMd(workDesign);
  const was = baseDesign != null ? parseDesignMd(baseDesign) : null;
  if (was && was.size && !work.size) {
    return {
      ...result, status: "broken",
      message: "DESIGN.md's front matter can't be read any more. It's the block between the two --- lines at the very top. " +
        "Keep it as plain `key: value` lines, nested with two-space indents, values in double quotes, a note after # " +
        "(`ink: \"#1a1a1a\"  # = --color-ink. Body text`); no lists, no values over several lines. " +
        `Compare with the base's copy (git show ${b.sha}:DESIGN.md) and put the block back in that shape.`,
    };
  }
  if (!work.size) result.notes.push("DESIGN.md has no front matter these checks can read (key: value lines between two --- lines at the very top), so there are no values to compare with tokens.css");
  if (baseDesign == null) result.notes.push(`DESIGN.md is new in this change (it isn't on ${b.label}), so anything out of step in it counts as this change's`);
  if (was) result.removed = removedEntries(was, work);
  const hexThen = new Set(baseDesign != null ? unquotedHex(baseDesign) : []);
  for (const line of unquotedHex(workDesign)) {
    if (hexThen.has(line)) continue;
    const key = line.split(":")[0];
    result.introduced.push({ entry: key, problem: `${key} has an unquoted value`,
      fix: `In DESIGN.md, \`${line}\` reads as no value at all, because an unquoted # starts a comment, so nothing checks it. Put the value in double quotes: \`${line.replace(/:\s*(#[0-9a-fA-F]{3,8})\b/, (_, h) => `: "${h}"`)}\`.` });
  }

  if (workTokens == null && baseTokens == null) {
    result.notes.push(`there's no ${tokensPath}, so DESIGN.md's values have nothing to be checked against`);
    return result;
  }
  if (workTokens == null) result.notes.push(`${tokensPath} is on ${b.label} but not in your working tree, so nothing DESIGN.md lists has a token any more. If removing it wasn't meant, bring it back: git checkout ${b.sha} -- ${tokensPath}`);

  const now = designDrift(workDesign, workTokens ?? "");
  // The base's verdict counts only where the base could be checked: both files there.
  const then = baseDesign != null && baseTokens != null ? designDrift(baseDesign, baseTokens) : { drift: [], undocumented: [] };
  const thenEntries = new Set(then.drift.map(entryOf));
  const nowEntries = new Set(now.drift.map(entryOf));
  const item = (line) => ({ entry: entryOf(line), problem: line, fix: explain(line, tokensPath) });
  for (const line of now.drift) (thenEntries.has(entryOf(line)) ? result.preExisting : result.introduced).push(item(line));
  result.fixed = then.drift.filter((line) => !nowEntries.has(entryOf(line))).map((line) => ({ entry: entryOf(line), problem: line }));
  const values = tokenValues(workTokens ?? "");
  if (was) result.unpinned = droppedPins(was, work, values);
  const undocumentedThen = new Set(then.undocumented);
  result.undocumented = now.undocumented.filter((t) => !undocumentedThen.has(t)).map((token) => ({ token, value: values.get(token) ?? null }));
  return result;
}

const plural = (n, one, many = one + "s") => `${n} ${n === 1 ? one : many}`;
const shown = (r) => (r.noValue ? `${r.path} (it has no value any more: put the value in double quotes, because an unquoted # starts a comment)`
  : r.entries ? `${r.path} (and ${r.entries === 1 ? "the entry" : `the ${r.entries} entries`} under it)` : r.path);

export function render(r) {
  const out = [];
  out.push(`Design check: ${r.design.path} and ${r.tokens.path} in your working tree` + (r.base ? `, compared with ${r.base}` : ""));
  for (const n of r.notes) out.push(`note: ${n}`);
  if (r.status === "cannot-check" || r.status === "no-design") { out.push("", r.message); return out.join("\n"); }
  if (r.status === "broken") { out.push("", r.message, "", "Result: fix DESIGN.md's front matter, run this again, then push."); return out.join("\n"); }

  if (r.introduced.length) {
    out.push("", `Out of step because of this change (${r.introduced.length}): fix these before you push.`);
    for (const f of r.introduced) out.push(`  - ${f.fix}`);
  }
  if (r.preExisting.length) {
    out.push("", `Already out of step on ${r.base} (${r.preExisting.length}): not this change's doing, and not a failure.`);
    for (const f of r.preExisting) out.push(`  - ${f.fix}`);
  }
  if (r.fixed.length) {
    out.push("", `Back in step thanks to this change (${r.fixed.length}):`);
    for (const f of r.fixed) out.push(`  - ${f.entry}`);
  }
  if (r.removed.length) {
    out.push("", `Removed from DESIGN.md's front matter (${r.removed.length}): not a failure; check each removal was meant.`);
    for (const x of r.removed) out.push(`  - ${shown(x)}`);
  }
  if (r.unpinned.length) {
    out.push("", `Token names dropped from DESIGN.md's notes (${r.unpinned.length}): not a failure, but without its token's name an entry may no longer be compared with ${r.tokens.path}. Unless that was meant, put \`# = --token\` back at the start of the entry's note.`);
    for (const u of r.unpinned) out.push(`  - ${u.path} no longer names ${u.token}${u.now ? ` (it names ${u.now} now)` : ""}`);
  }
  if (r.undocumented.length) {
    out.push("", `--color-* tokens DESIGN.md no longer lists, or doesn't list yet (${r.undocumented.length}): not a failure. If a color is part of the brand, add it under colors: in DESIGN.md with its token named (\`name: "#hex"  # = --color-name\`).`);
    for (const u of r.undocumented) out.push(`  - ${u.token}${u.value ? ` (${u.value})` : ""}`);
  }
  out.push("", r.introduced.length
    ? `Result: this change put DESIGN.md and ${r.tokens.path} out of step in ${plural(r.introduced.length, "place")}. Fix ${r.introduced.length === 1 ? "it" : "them"}, run this again, then push.`
    : "Result: nothing new is out of step.");
  return out.join("\n");
}

export const exitCodeOf = (r) =>
  r.status === "cannot-check" ? EXIT.CANNOT_CHECK : r.status === "broken" || r.introduced.length ? EXIT.OUT_OF_STEP : EXIT.CLEAN;

const USAGE = "Usage: node .blinkpages/design-check.mjs [--base <ref>] [--json]";
export function parseArgs(argv) {
  const opts = { base: null, json: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--json") { opts.json = true; continue; }
    if (a !== "--base") return { error: `Unknown argument: ${a}. ${USAGE}` };
    const v = argv[i + 1];
    if (v === undefined || v.startsWith("--")) return { error: "--base needs a value" };
    opts.base = v;
    i++;
  }
  return opts;
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.error) { process.stderr.write(opts.error + "\n"); process.exit(EXIT.CANNOT_CHECK); }
  const r = designCheck({ base: opts.base });
  process.stdout.write((opts.json ? JSON.stringify(r, null, 2) : render(r)) + "\n");
  process.exitCode = exitCodeOf(r);
}

// Real paths on both sides, so a symlinked bundle still runs (as voice-check.mjs does).
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { main(); }
  catch (e) { process.stderr.write(`design-check couldn't run: ${(e && e.message) || e}\n`); process.exit(EXIT.CANNOT_CHECK); }
}
