#!/usr/bin/env node
// voice-check.mjs: check the words a change ADDED against this site's Voice rules (platform ADR-134).
//
// The site's Voice lives in two files the owner manages from the console (Design system → Voice):
// reference/voice-rules.json (words to use and avoid, spellings, checks, free-form rules) and
// reference/voice-and-tone.md (tone, in prose). The console saves them straight to the LIVE branch, so a
// draft can carry a stale copy: both are read from origin/<live>, never from the checkout. The checker is
// voice-rules.mjs beside this file, a byte-identical copy of the editor's compose/voice-rules.mjs (the
// platform's voice-rules-lockstep test holds the copies equal).
//
// Which text counts as added: `git diff <base>` against the WORKING TREE (uncommitted work counts) plus
// untracked files, the "+" lines of files that carry text. Never reference/, .claude/, .agents/,
// .blinkpages/, .github/, dist/, root-level files (README, DESIGN.md, config), lockfiles, binaries or CSS.
//   - With a build (dist/ exists and is newer than every changed file): the built pages' visible text is
//     checked, and only findings in the added text are kept (introduced()), so problems a page already had
//     never set off a fix.
//   - Without one: source mode, the added lines themselves. Coarser (no components, more false positives),
//     and the output says so.
//
// Usage, from the site repo's root:
//   node .blinkpages/voice-check.mjs [--base <sha>] [--dist <dir>] [--json] [--rules <file>]
//     --base   where "added" starts (default: where this branch left origin/<live>, its merge-base). A job
//              passes the commit it started from, so earlier work on the draft is not counted as its own.
//     --dist   the build to read (default dist/)
//     --json   { mode, rulesFrom, breaks, review, checker, live, base, pages, notes, lens, passages }
//     --rules  read the rules from this file instead of the live branch (tests, a what-if)
//
// Exit: 0 nothing breaks a rule (judgement calls may remain) · 1 something breaks a rule · 2 couldn't check
// (not a git repo, a bad --base). No rules, or a broken rules file, is 0: Voice never blocks a job.
// No dependencies. No network: it reads local git only, so `git fetch origin` first for fresh rules.
//
// Editing the rules file itself (when the owner asks the AI to change their Voice). These two read the
// WORKING TREE's reference/voice-rules.json (or --file), never the live branch's:
//   node .blinkpages/voice-check.mjs --format-rules [--file <path>] [--json]
//     rewrites the file in the form the console saves (serializeRules), so a hand edit reads like a console
//     save. Exit 0 rewritten, or already in that form · 1 the file has a problem: nothing written · 2 couldn't
//     read or write it. Entries the checker can't use (an empty word, a bad headline length) are dropped,
//     and the output names each one.
//   node .blinkpages/voice-check.mjs --validate-rules [--file <path>] [--json]
//     Exit 0 no file, or it reads with no mistakes and is byte for byte the form the console saves · 1 it has
//     a problem, or it reads but isn't in that form (run --format-rules) · 2 couldn't read it.
// A rules change takes effect once the draft is published: every check reads the live branch's rules.

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync, realpathSync, writeFileSync } from "node:fs";
import { join, relative, resolve, extname, sep } from "node:path";
import { fileURLToPath } from "node:url";
import {
  parseRules, serializeRules, isEmptyRules, segmentsFromHtml, segmentsFromSource, checkSegments, introduced, formatFindings,
  toneSections, foldText, copyOf, VOICE_RULES_PATH, VOICE_TONE_PATH, CHECKER_VERSION,
} from "./voice-rules.mjs";

export const EXIT = { CLEAN: 0, BREAKS: 1, CANNOT_CHECK: 2 };
export const NO_RULES = "No Voice rules on this site.";

// Paths whose added lines are never site copy. A prefix ending in "/" is a directory anywhere at the root.
const EXCLUDED_DIRS = ["reference/", ".claude/", ".agents/", ".blinkpages/", ".github/", ".migrate-to-astro/",
  ".precision-images/", ".precision-source/", "dist/", "node_modules/", ".astro/"];
const EXCLUDED_FILES = new Set(["package.json", "package-lock.json", "npm-shrinkwrap.json", "yarn.lock", "pnpm-lock.yaml", "bun.lock", "bun.lockb"]);
// Files that can carry visible copy. CSS never does (content: strings aside), and an image is not text.
const TEXT_EXT = new Set([".astro", ".md", ".mdx", ".markdown", ".html", ".htm", ".js", ".mjs", ".cjs", ".jsx",
  ".ts", ".tsx", ".mts", ".cts", ".json", ".yaml", ".yml", ".toml", ".svelte", ".vue", ".txt", ".njk", ".liquid", ".hbs"]);
// dist/ folders that are not the site's pages: Astro's assets, the platform's routes, the console's pages.
const SKIP_DIST = new Set(["_astro", "_blink", "design-system", "style-library", "admin"]);
const MAX_UNTRACKED_BYTES = 1024 * 1024;
const MAX_PASSAGES = 80;

const posix = (p) => p.split(sep).join("/");

export function isCopyPath(path, { extraDirs = [] } = {}) {
  const p = posix(path).replace(/^\.\//, "");
  if (!p || EXCLUDED_FILES.has(p.split("/").pop())) return false;
  if ([...EXCLUDED_DIRS, ...extraDirs].some((d) => p.startsWith(d))) return false;
  const ext = extname(p).toLowerCase();
  if (!p.includes("/")) return ext === ".html" || ext === ".htm"; // README, DESIGN.md, CLAUDE.md, config: not copy
  return TEXT_EXT.has(ext);
}

// The added lines of `git diff --unified=0`, per file. A "+" line inside a hunk is content, whatever it starts
// with; the "+++ b/<path>" header only ever comes before the first hunk.
export function parseAddedLines(diff, sign = "+") {
  const files = new Map();
  let path = null, inHunk = false;
  for (const line of String(diff).split("\n")) {
    if (line.startsWith("diff --git ")) { path = null; inHunk = false; continue; }
    // A removed file has no new name, and its old one is all `sign` "-" needs.
    const name = !inHunk && (sign === "-" && line.startsWith("--- ") ? /^a\// : line.startsWith("+++ ") ? /^b\// : null);
    if (name) {
      const p = line.slice(4).replace(/^"(.*)"$/, "$1");
      if (p !== "/dev/null") path = p.replace(name, "");
      continue;
    }
    if (line.startsWith("@@")) { inHunk = true; continue; }
    if (inHunk && path && line.startsWith(sign)) {
      if (!files.has(path)) files.set(path, []);
      files.get(path).push(line.slice(1));
    }
  }
  return files;
}

// A built file's page: about/index.html → /about/, index.html → /, about.html → /about.
export function pageForDist(rel) {
  const p = posix(rel);
  if (p === "index.html") return "/";
  if (p.endsWith("/index.html")) return "/" + p.slice(0, -"index.html".length);
  return "/" + p.replace(/\.html?$/, "");
}

// A source file's page, when its path says it (src/pages/about.astro → /about/; public/x/index.html → /x/).
// Dynamic routes, components and content entries have no page of their own here: null.
export function pageForSource(path) {
  const p = posix(path);
  let m = p.match(/^src\/pages\/(.+)\.(astro|md|mdx|markdown|html)$/);
  if (m) {
    if (/[[\]]/.test(m[1])) return null;
    const route = m[1].replace(/(^|\/)index$/, "");
    return route ? `/${route}/` : "/";
  }
  m = p.match(/^public\/(.+\.html?)$/);
  return m ? pageForDist(m[1]) : null;
}

function makeGit(root) {
  return (args) => {
    try { return execFileSync("git", ["-C", root, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 256 * 1024 * 1024 }); }
    catch { return null; }
  };
}
const short = (sha) => String(sha).slice(0, 7);

// The live branch: the tenant marker's github.branch, else the remote's default branch, else main.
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

const resolves = (git, ref) => !!(git(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]) || "").trim();

// The two Voice files, from origin/<live>. Only when that ref can't be read at all (no remote, never fetched)
// does the working tree stand in, and the output says so: a draft's copy may be stale.
export function loadVoice(root, live, { rulesFile = null, cwd = root, git = makeGit(root) } = {}) {
  const ref = `origin/${live}`;
  const notes = [];
  const fromRef = resolves(git, ref);
  const read = (path) => {
    if (fromRef) return git(["cat-file", "-e", `${ref}:${path}`]) === null ? null : git(["show", `${ref}:${path}`]);
    const f = join(root, path);
    return existsSync(f) ? readFileSync(f, "utf8") : null;
  };
  if (!fromRef) notes.push(`couldn't read ${ref} (run \`git fetch origin\`), so the Voice files came from your working tree, which may be an older copy than the live site's`);
  let rulesText, rulesFrom;
  if (rulesFile) {
    const f = resolve(cwd, rulesFile);
    rulesText = existsSync(f) ? readFileSync(f, "utf8") : null;
    rulesFrom = rulesFile;
    if (rulesText === null) notes.push(`${rulesFile} doesn't exist`);
  } else {
    rulesText = read(VOICE_RULES_PATH);
    rulesFrom = fromRef ? `${ref}:${VOICE_RULES_PATH}` : `working tree:${VOICE_RULES_PATH}`;
  }
  const toneText = read(VOICE_TONE_PATH);
  return { parsed: parseRules(rulesText), rulesFrom, toneText, toneFrom: fromRef ? ref : "working tree", notes };
}

// Where "added" starts. Default: the merge-base of HEAD and origin/<live> (on the live branch, origin/<live>
// itself), so live-site changes the draft hasn't merged never count as the draft's own words.
export function resolveBase(root, live, baseOpt, git = makeGit(root)) {
  if (baseOpt) {
    const sha = (git(["rev-parse", "--verify", "--quiet", `${baseOpt}^{commit}`]) || "").trim();
    return sha ? { base: sha, label: baseOpt } : { error: `--base ${baseOpt} is not a commit in this repository` };
  }
  for (const ref of [`origin/${live}`, live]) {
    if (!resolves(git, ref)) continue;
    const mb = (git(["merge-base", ref, "HEAD"]) || "").trim();
    return mb ? { base: mb, label: `${ref} (${short(mb)})` } : { base: ref, label: ref };
  }
  if (resolves(git, "HEAD")) return { base: "HEAD", label: "HEAD (uncommitted changes only: no live branch to compare with)" };
  return { error: "this repository has no commits to compare with" };
}

// The added lines of every copy-carrying file since `base`, uncommitted and untracked work included, and the lines
// the same diff removed (`removed`): an edited line is in both, whole, with the words it already had.
export function addedLines(root, base, { extraDirs = [], git = makeGit(root) } = {}) {
  // Prefixes pinned: diff.noprefix or diff.mnemonicPrefix in someone's git config would change "+++ b/".
  const diff = git(["-c", "core.quotePath=false", "diff", "--unified=0", "--no-color", "--no-ext-diff", "--src-prefix=a/", "--dst-prefix=b/", "-M", base, "--"]);
  if (diff === null) return { error: `git diff ${base} failed` };
  const files = new Map();
  for (const [p, lines] of parseAddedLines(diff)) if (isCopyPath(p, { extraDirs })) files.set(p, lines);
  for (const p of (git(["ls-files", "--others", "--exclude-standard", "-z"]) || "").split("\0").filter(Boolean)) {
    if (!isCopyPath(p, { extraDirs })) continue;
    try {
      const f = join(root, p);
      if (statSync(f).size > MAX_UNTRACKED_BYTES) continue;
      const text = readFileSync(f, "utf8");
      if (!text.includes("\0")) files.set(p, text.split("\n"));
    } catch { /* gone or unreadable: not this check's business */ }
  }
  const removed = new Map([...parseAddedLines(diff, "-")].filter(([p]) => isCopyPath(p, { extraDirs })));
  return { files, removed };
}

function htmlFiles(distDir) {
  const out = [];
  const walk = (dir, rel) => {
    for (const name of readdirSync(dir)) {
      const abs = join(dir, name);
      const r = rel ? `${rel}/${name}` : name;
      let st; try { st = statSync(abs); } catch { continue; }
      if (st.isDirectory()) { if (!(rel === "" && SKIP_DIST.has(name))) walk(abs, r); }
      else if (/\.html?$/i.test(name)) out.push({ abs, rel: r, mtime: st.mtimeMs });
    }
  };
  walk(distDir, "");
  return out;
}

// One finding per rule, place and wording, however many pages share it (a header or footer change repeats
// on every page): `pages` lists them, `page` stays the first.
export function collapseAcrossPages(findings) {
  const by = new Map();
  for (const f of findings) {
    const k = [f.id, f.severity, f.role, f.context].join("\u0000");
    const g = by.get(k);
    if (g) { if (f.page && !g.pages.includes(f.page)) g.pages.push(f.page); continue; }
    by.set(k, { ...f, pages: f.page ? [f.page] : [] });
  }
  return [...by.values()];
}

const wordsOf = (s) => s.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w));
// A built segment is a changed passage when three of its words in a row (or all of a shorter one) were added.
function isChangedSegment(seg, added) {
  const w = wordsOf(seg.text);
  if (!w.length) return false;
  const n = Math.min(3, w.length);
  for (let i = 0; i + n <= w.length; i++) if (added.includes(foldText(w.slice(i, i + n).join(" ")))) return true;
  return false;
}
function passagesOf(segments, keep) {
  const by = new Map();
  for (const s of segments) {
    if (s.role === "eyebrow" || !keep(s)) continue;
    const k = s.role + "\u0000" + s.text;
    const g = by.get(k);
    if (g) { if (s.page && !g.pages.includes(s.page)) g.pages.push(s.page); continue; }
    if (by.size >= MAX_PASSAGES) continue;
    by.set(k, { text: s.text.length > 600 ? s.text.slice(0, 600) + "…" : s.text, role: s.role, pages: s.page ? [s.page] : [], source: s.source || null });
  }
  return [...by.values()];
}

// Words that were on the lines the change edited are the page's, not the job's: taking a link out of a paragraph shows
// the whole paragraph as added. A finding the removed lines hold just the same is dropped; a headline only when it was
// there whole, since a job that made one longer did break the rule.
function notThereBefore(findings, removedText) {
  if (!foldText(removedText)) return findings;
  const was = foldText(removedText);
  const had = new Set(introduced(findings, removedText).filter((f) => !f.loose));
  return findings.filter((f) => (f.kind === "headlineMaxWords" || f.kind === "noEyebrow" ? !was.includes(foldText(f.segment)) : !had.has(f)));
}

// The whole check. Returns a result object; render() turns it into text, main() into an exit code.
export function voiceCheck({ cwd: cwdIn = process.cwd(), base: baseOpt = null, dist = null, rules: rulesFile = null } = {}) {
  const cwd = realpathSync(cwdIn); // git answers with real paths (macOS /var → /private/var): resolve --dist alike
  const top = (() => { try { return execFileSync("git", ["-C", cwd, "rev-parse", "--show-toplevel"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim(); } catch { return null; } })();
  const result = { status: "checked", mode: null, rulesFrom: null, breaks: [], review: [], checker: CHECKER_VERSION, live: null, base: null, pages: 0, notes: [], lens: null, passages: [] };
  if (!top) return { ...result, status: "cannot-check", message: "Not inside a git repository: run this from the site's repository." };
  const root = top;
  const git = makeGit(root);
  const live = liveBranch(root, git);
  result.live = live;

  const voice = loadVoice(root, live, { rulesFile, cwd, git });
  result.rulesFrom = voice.rulesFrom;
  result.notes.push(...voice.notes);
  const tone = voice.toneText != null && !toneSections(voice.toneText).skeleton;
  const freeForm = voice.parsed.rules.rules;
  const lens = (reviewCount, anyAdded) => {
    const why = [];
    if (freeForm.length) why.push(`${freeForm.length} free-form rule${freeForm.length === 1 ? "" : "s"}`);
    if (tone) why.push("tone notes in reference/voice-and-tone.md");
    if (reviewCount) why.push(`${reviewCount} judgement call${reviewCount === 1 ? "" : "s"}`);
    return { needed: anyAdded && why.length > 0, why, rules: freeForm, tone, toneFrom: voice.toneFrom };
  };

  const distDir = dist ? resolve(cwd, dist) : join(root, "dist");
  const distRel = posix(relative(root, distDir));
  const extraDirs = distRel && !distRel.startsWith("..") ? [distRel.replace(/\/?$/, "/")] : [];
  const b = resolveBase(root, live, baseOpt, git);
  if (b.error) return { ...result, status: "cannot-check", message: b.error };
  result.base = b.label;
  const a = addedLines(root, b.base, { extraDirs, git });
  if (a.error) return { ...result, status: "cannot-check", message: a.error };
  const said = (m) => copyOf([...m.values()].map((l) => l.join("\n")).join("\n"));
  const addedText = said(a.files), removedText = said(a.removed);
  const anyAdded = !!foldText(addedText);

  if (voice.parsed.error) {
    return { ...result, status: "broken", message: `${voice.rulesFrom}: ${voice.parsed.error.message}`, lens: lens(0, anyAdded) };
  }
  result.notes.push(...voice.parsed.warnings);
  if (isEmptyRules(voice.parsed.rules)) return { ...result, status: "no-rules", message: NO_RULES, lens: lens(0, anyAdded) };
  if (!anyAdded) return { ...result, status: "nothing-added", message: `No site copy added since ${b.label}: nothing to check.`, lens: lens(0, false) };

  const rules = voice.parsed.rules;
  let findings;
  let html = existsSync(distDir) && statSync(distDir).isDirectory() ? htmlFiles(distDir) : [];
  if (html.length) {
    const built = html.reduce((m, h) => Math.max(m, h.mtime), 0); // no spread: a big site has thousands of pages
    const newer = [...a.files.keys()].filter((p) => { try { return statSync(join(root, p)).mtimeMs > built; } catch { return false; } });
    if (newer.length) {
      result.notes.push(`the build in ${distRel || distDir} is older than your changes (${newer.slice(0, 3).join(", ")}${newer.length > 3 ? ", …" : ""}), so this ran in source mode; build again (npm run build) to check the built pages`);
      html = [];
    }
  }
  if (html.length) {
    result.mode = "build";
    result.pages = html.length;
    const segs = html.flatMap((h) => segmentsFromHtml(readFileSync(h.abs, "utf8"), { page: pageForDist(h.rel) }));
    findings = notThereBefore(introduced(checkSegments(rules, segs), addedText, rules), removedText);
    const added = foldText(addedText);
    result.passages = passagesOf(segs, (s) => isChangedSegment(s, added));
  } else {
    result.mode = "source";
    const segs = [...a.files].flatMap(([file, lines]) => segmentsFromSource(lines.join("\n"), { file, page: pageForSource(file) }));
    findings = notThereBefore(checkSegments(rules, segs), removedText);
    result.passages = passagesOf(segs, () => true);
  }
  const all = collapseAcrossPages(findings);
  result.breaks = all.filter((f) => f.severity === "breaks");
  result.review = all.filter((f) => f.severity !== "breaks");
  result.lens = lens(result.review.length, true);
  return result;
}

const forDisplay = (list) => list.map((f) => (f.pages && f.pages.length > 1 ? { ...f, page: `${f.pages[0]} and ${f.pages.length - 1} more page${f.pages.length > 2 ? "s" : ""}` } : f));

export function render(r) {
  const out = [];
  const where = r.mode === "build" ? `the build (${r.pages} page${r.pages === 1 ? "" : "s"})` : r.mode === "source" ? "source mode (no build)" : null;
  out.push(`Voice check (${r.checker})` + [where, r.rulesFrom ? `rules from ${r.rulesFrom}` : null, r.base ? `added since ${r.base}` : null].filter(Boolean).map((s, i) => (i ? " · " : ": ") + s).join(""));
  for (const n of r.notes) out.push(`note: ${n}`);
  if (r.status !== "checked") {
    out.push("", r.message);
  } else {
    out.push("");
    out.push(r.breaks.length ? `Breaks a rule (${r.breaks.length}):\n${formatFindings(forDisplay(r.breaks))}` : "Breaks a rule: none.");
    out.push("");
    out.push(r.review.length ? `Needs a judgement call (${r.review.length}):\n${formatFindings(forDisplay(r.review))}` : "Needs a judgement call: none.");
  }
  if (r.lens) {
    out.push("");
    out.push(r.lens.needed
      ? `Voice lens: run it once on the changed passages (${r.lens.why.join(", ")}). --json lists them under "passages".`
      : r.lens.why.length
        ? "Voice lens: not needed (this change added no site copy)."
        : "Voice lens: not needed (no free-form rules, tone notes or judgement calls for this change).");
  }
  return out.join("\n");
}

export const exitCodeOf = (r) => (r.status === "cannot-check" ? EXIT.CANNOT_CHECK : r.breaks.length ? EXIT.BREAKS : EXIT.CLEAN);

// --- the rules file itself: --validate-rules and --format-rules ------------------------------------------
// For an AI that edits reference/voice-rules.json because the owner asked. It reads the WORKING TREE's copy
// (or --file), never origin/<live>: what is checked is the edit about to be committed. The form the console
// saves is serializeRules of what parseRules reads, as the editor's planVoiceSave writes it.
const FORMAT_CMD = "node .blinkpages/voice-check.mjs --format-rules";
const TAKES_EFFECT = "a Voice change takes effect once the draft is published: every check reads the live branch's rules";

export function rulesFileCheck({ cwd: cwdIn = process.cwd(), file = null, write = false } = {}) {
  const cwd = realpathSync(cwdIn);
  const top = (() => { try { return execFileSync("git", ["-C", cwd, "rev-parse", "--show-toplevel"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim(); } catch { return null; } })();
  const path = file ? resolve(cwd, file) : join(top || cwd, VOICE_RULES_PATH);
  const shown = file || VOICE_RULES_PATH;
  const result = { action: write ? "format-rules" : "validate-rules", status: null, file: shown, checker: CHECKER_VERSION, errors: [], dropped: [], changed: false, message: null, notes: [] };
  if (!existsSync(path)) return { ...result, status: "absent", message: `${shown} doesn't exist: no Voice rules to ${write ? "format" : "check"}.` };
  let text;
  try {
    if (!statSync(path).isFile()) throw new Error("it isn't a file");
    text = readFileSync(path, "utf8");
  } catch (e) { return { ...result, status: "cannot-check", message: `Couldn't read ${shown}: ${(e && e.message) || e}` }; }

  const parsed = parseRules(text);
  if (parsed.error) result.errors.push(parsed.error.message);
  else if (text.trim()) {
    const obj = JSON.parse(text); // parseRules has just read it
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) result.errors.push("it isn't laid out the way the console saves it (the whole file is one { … } block of rules)");
  }
  if (result.errors.length) {
    return { ...result, status: "problem",
      message: `${shown} has a problem: ${result.errors.join("; ")}. ${write ? "Nothing was written. " : ""}Fix it, keeping the file one { … } block as the console saves it, then run this again.` };
  }
  // Entries the checker can't use (an empty word, a headline length out of range): the form the console
  // saves leaves them out, so formatting drops them. Named, so nothing goes silently.
  result.dropped = parsed.warnings;
  const canonical = serializeRules(parsed.rules);
  const ok = () => (file ? [] : [TAKES_EFFECT]);
  if (!write) {
    if (canonical === text) return { ...result, status: "valid", notes: ok(), message: `${shown} reads with no mistakes, in the form the console saves.` };
    return { ...result, status: "not-canonical",
      message: `${shown} reads, but isn't in the form the console saves. Run ${FORMAT_CMD}${file ? ` --file ${file}` : ""}, then this again.` };
  }
  if (canonical === text) return { ...result, status: "formatted", notes: ok(), message: `${shown} is already in the form the console saves: nothing to change.` };
  try { writeFileSync(path, canonical); }
  catch (e) { return { ...result, status: "cannot-check", message: `Couldn't write ${shown}: ${(e && e.message) || e}` }; }
  return { ...result, status: "formatted", changed: true, notes: ok(), message: `Rewrote ${shown} in the form the console saves.` };
}

export function renderRulesFile(r) {
  const out = [`Voice rules (${r.checker}): ${r.message}`];
  if (r.dropped.length) {
    out.push(r.action === "format-rules" && r.changed ? "Left out, because the checker can't use them:" : "Formatting would leave out, because the checker can't use them:");
    for (const d of r.dropped) out.push(`  - ${d}`);
  }
  for (const n of r.notes) out.push(`note: ${n}`);
  return out.join("\n");
}

export const rulesExitCodeOf = (r) =>
  r.status === "cannot-check" ? EXIT.CANNOT_CHECK : r.status === "problem" || r.status === "not-canonical" ? EXIT.BREAKS : EXIT.CLEAN;

const USAGE = "Usage: node .blinkpages/voice-check.mjs [--base <sha>] [--dist <dir>] [--json] [--rules <file>], " +
  "or node .blinkpages/voice-check.mjs --validate-rules|--format-rules [--file <path>] [--json]";
const KNOWN = new Set(["--base", "--dist", "--json", "--rules", "--validate-rules", "--format-rules", "--file"]);
const VALUE = new Set(["--base", "--dist", "--rules", "--file"]);
const ACTIONS = { "--validate-rules": "validate-rules", "--format-rules": "format-rules" };
export function parseArgs(argv) {
  const opts = { base: null, dist: null, rules: null, json: false, action: null, file: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!KNOWN.has(a)) return { error: `Unknown argument: ${a}. ${USAGE}` };
    if (a === "--json") { opts.json = true; continue; }
    if (ACTIONS[a]) {
      if (opts.action && opts.action !== ACTIONS[a]) return { error: "--validate-rules and --format-rules don't go together: format first, then validate" };
      opts.action = ACTIONS[a];
      continue;
    }
    const v = argv[i + 1];
    if (v === undefined || (VALUE.has(a) && v.startsWith("--"))) return { error: `${a} needs a value` };
    opts[a.slice(2)] = v;
    i++;
  }
  if (opts.action && (opts.base || opts.dist || opts.rules)) {
    return { error: `--${opts.action} reads only the working tree's rules file: --base, --dist and --rules don't go with it (--file <path> names another file)` };
  }
  if (opts.file && !opts.action) return { error: "--file goes with --validate-rules or --format-rules (to check copy against another rules file, use --rules)" };
  return opts;
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.error) { process.stderr.write(opts.error + "\n"); process.exit(EXIT.CANNOT_CHECK); }
  if (opts.action) {
    const f = rulesFileCheck({ file: opts.file, write: opts.action === "format-rules" });
    process.stdout.write((opts.json ? JSON.stringify(f, null, 2) : renderRulesFile(f)) + "\n");
    process.exitCode = rulesExitCodeOf(f);
    return;
  }
  const r = voiceCheck({ base: opts.base, dist: opts.dist, rules: opts.rules });
  process.stdout.write((opts.json ? JSON.stringify(r, null, 2) : render(r)) + "\n");
  process.exitCode = exitCodeOf(r);
}

// Real paths on both sides, so a symlinked bundle still runs (as wait-deploy.mjs does).
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { main(); }
  catch (e) { process.stderr.write(`voice-check couldn't run: ${(e && e.message) || e}\n`); process.exit(EXIT.CANNOT_CHECK); }
}
