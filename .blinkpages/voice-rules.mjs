// voice-rules.mjs — the site's Voice rules (ADR-0197): the one deterministic checker every path shares.
//
// WHAT. A site keeps its tone in reference/voice-and-tone.md (prose, for people and the AI) and its checkable
// rules in reference/voice-rules.json (owned by the console's Design system → Voice view). This module
// parses and writes the rules file, pulls the visible text out of a built page, and checks that text
// against the rules: words to avoid, words written a set way, and a fixed menu of checks (em dashes,
// exclamation marks, contractions, headline length, eyebrow text). Free-form rules are prose the AI lens
// judges; nothing here pretends to check them.
//
// WHO USES IT. One source, byte-identical copies (a lockstep test in the platform repo holds them equal):
//   - the editor worker (the console view, the inline "on your avoid list" warning) imports it from here;
//   - compose (release.mjs vendors compose/*.mjs flat into astro-site-ops);
//   - the runner (blinkpages-runner/container/voice-rules.mjs) checks text a Smart job wrote;
//   - the Precision skills (managed-skills/tenant-scripts/voice-rules.mjs, driven by voice-check.mjs).
// So it imports NOTHING: not node builtins (the Worker), not siblings (the runner and skills copy it alone).
//
// SEVERITY. "breaks" is mechanical and certain. "review" is a match a person (or the AI lens) has to judge:
// an avoid or spelling rule that carries an "allowed when" note, and every eyebrow candidate.
//
// ALLOWED HERE. `allow` holds the sentences the owner said are right as they are, each for one rule:
// { rule: "avoid" | "writeAs" | a check's key, word (for the first two), text }. An entry covers a match only
// when the sentence around it (passageOf) IS that text, wherever it appears, so allowing a one-word heading
// ("Unlock") never switches the word's rule off. `except.text` on an avoid rule is the older, looser form, kept
// for files written by hand: any passage that contains the snippet. A checker from before `allow` keeps the key
// and ignores it.

export const VOICE_RULES_PATH = "reference/voice-rules.json";
export const VOICE_TONE_PATH = "reference/voice-and-tone.md";
export const CHECKER_VERSION = "voice-rules/2"; // 2: `allow`
export const MAX_RULES_BYTES = 65536;
export const RULES_NOTE = "Managed in your site console under Design system → Voice. The AI reads this file before it writes, and checks its work against it.";

const CAPS = { use: 200, avoid: 500, writeAs: 200, rules: 50, exceptPages: 50, exceptText: 50, also: 20, allow: 300 };
const LEN = { term: 80, note: 200, phrase: 80, instead: 80, when: 200, page: 200, text: 300, form: 60, rule: 300 };
export const CHECK_KEYS = ["emDash", "exclamation", "contractions", "headlineMaxWords", "noEyebrow"];

// Words that read as machine-written. The console offers each with an Add button; none is enforced until
// the owner adds it (owner decision, 2026-12-07). `instead` is a suggestion the owner can change.
export const SUGGESTED = Object.freeze({
  avoid: Object.freeze([
    { phrase: "delve", instead: "look at" },
    { phrase: "elevate", instead: "improve" },
    { phrase: "seamless", instead: "smooth" },
    { phrase: "seamlessly", instead: "smoothly" },
    { phrase: "unlock", instead: "get" },
    { phrase: "unleash" },
    { phrase: "game-changer" },
    { phrase: "game-changing" },
    { phrase: "cutting-edge", instead: "new" },
    { phrase: "world-class", instead: "proven" },
    { phrase: "best-in-class" },
    { phrase: "leverage", instead: "use" },
    { phrase: "utilize", instead: "use" },
    { phrase: "synergy" },
    { phrase: "robust", instead: "strong" },
    { phrase: "empower", instead: "help" },
    { phrase: "revolutionize" },
    { phrase: "revolutionary" },
    { phrase: "transformative" },
    { phrase: "tapestry" },
    { phrase: "embark" },
    { phrase: "supercharge" },
    { phrase: "in today's fast-paced world" },
  ].map((s) => Object.freeze(s))),
  checks: Object.freeze({ emDash: true }),
});

// ---------------------------------------------------------------------------------------------------------
// The rules file

export function emptyRules() {
  return { use: [], avoid: [], writeAs: [], checks: {}, rules: [], allow: [], extra: {} };
}

export const isEmptyRules = (r) =>
  !r || (!r.use.length && !r.avoid.length && !r.writeAs.length && !r.rules.length && !CHECK_KEYS.some((k) => r.checks[k]));

const str = (v, max) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");
const strList = (v, cap, max) => {
  if (!Array.isArray(v)) return [];
  const out = [];
  for (const x of v) {
    const s = str(x, max);
    if (s && !out.includes(s)) out.push(s);
    if (out.length >= cap) break;
  }
  return out;
};

// Validate and canonicalize a parsed rules object. Bad entries are dropped with a warning, never thrown:
// a broken rule must not stop a job, and the console shows the warnings so the owner can fix them.
export function normalizeRules(obj) {
  const rules = emptyRules();
  const warnings = [];
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) {
    if (obj != null) warnings.push("The rules file isn't laid out the way the console saves it, so it was ignored.");
    return { rules, warnings };
  }
  const seen = (list, key) => new Set(list.map((e) => e[key].toLowerCase()));

  for (const e of Array.isArray(obj.use) ? obj.use : []) {
    const term = str(e && typeof e === "object" ? e.term : e, LEN.term);
    if (!term) { warnings.push("A word to use was empty and was skipped."); continue; }
    if (seen(rules.use, "term").has(term.toLowerCase())) continue;
    const out = { term };
    const note = str(e && e.note, LEN.note);
    if (note) out.note = note;
    rules.use.push(out);
    if (rules.use.length >= CAPS.use) break;
  }
  for (const e of Array.isArray(obj.avoid) ? obj.avoid : []) {
    const phrase = str(e && typeof e === "object" ? e.phrase : e, LEN.phrase);
    if (!phrase) { warnings.push("A word to avoid was empty and was skipped."); continue; }
    if (seen(rules.avoid, "phrase").has(phrase.toLowerCase())) continue;
    const out = { phrase };
    const instead = str(e && e.instead, LEN.instead);
    const when = str(e && e.when, LEN.when);
    if (instead) out.instead = instead;
    if (when) out.when = when;
    const ex = e && e.except && typeof e.except === "object" ? e.except : null;
    if (ex) {
      const pages = strList(ex.pages, CAPS.exceptPages, LEN.page);
      const text = strList(ex.text, CAPS.exceptText, LEN.text);
      if (pages.length || text.length) out.except = { ...(pages.length ? { pages } : {}), ...(text.length ? { text } : {}) };
    }
    rules.avoid.push(out);
    if (rules.avoid.length >= CAPS.avoid) break;
  }
  for (const e of Array.isArray(obj.writeAs) ? obj.writeAs : []) {
    const form = str(e && typeof e === "object" ? e.form : e, LEN.form);
    if (!form) { warnings.push("A spelling rule was empty and was skipped."); continue; }
    if (seen(rules.writeAs, "form").has(form.toLowerCase())) continue;
    const out = { form };
    const also = strList(e && e.also, CAPS.also, LEN.form).filter((a) => a.toLowerCase() !== form.toLowerCase());
    const when = str(e && e.when, LEN.when);
    if (also.length) out.also = also;
    if (when) out.when = when;
    rules.writeAs.push(out);
    if (rules.writeAs.length >= CAPS.writeAs) break;
  }
  const c = obj.checks && typeof obj.checks === "object" ? obj.checks : {};
  for (const k of ["emDash", "exclamation", "contractions", "noEyebrow"]) if (c[k] === true) rules.checks[k] = true;
  const h = c.headlineMaxWords;
  if (h != null && h !== false) {
    const n = Number(typeof h === "object" ? h.n : h);
    if (Number.isInteger(n) && n >= 1 && n <= 40) {
      let levels = typeof h === "object" && Array.isArray(h.levels) ? [...new Set(h.levels.map(Number))].filter((x) => Number.isInteger(x) && x >= 1 && x <= 6).sort() : [];
      if (!levels.length) levels = [1, 2];
      rules.checks.headlineMaxWords = { n, levels };
    } else warnings.push("The headline length check needs a whole number of words from 1 to 40, so it was skipped.");
  }
  rules.rules = strList(obj.rules, CAPS.rules, LEN.rule);
  // An entry for a word no longer on its list is dropped: it can't cover anything, and the word may come back
  // meaning something else. One for a check stays while the check is off.
  const had = new Set();
  for (const e of Array.isArray(obj.allow) ? obj.allow : []) {
    const rule = str(e && e.rule, 40), word = str(e && e.word, LEN.phrase), text = str(e && e.text, LEN.text);
    const list = rule === "avoid" ? rules.avoid.map((a) => a.phrase) : rule === "writeAs" ? rules.writeAs.map((w) => w.form) : null;
    const on = list ? list.find((x) => x.toLowerCase() === word.toLowerCase()) : CHECK_KEYS.includes(rule) ? "" : undefined;
    if (!text || on === undefined) continue;
    const key = allowKey(rule, on, text);
    if (had.has(key)) continue;
    had.add(key);
    rules.allow.push({ rule, ...(on ? { word: on } : {}), text });
    if (rules.allow.length >= CAPS.allow) break;
  }
  for (const [k, v] of Object.entries(obj)) {
    if (!["$note", "v", "use", "avoid", "writeAs", "checks", "rules", "allow"].includes(k)) rules.extra[k] = v;
  }
  return { rules, warnings };
}

// Parse the file's text. A missing file is "no rules" (never seeded: no file means nothing to enforce);
// a broken file is "no rules" plus an error that names the line, so nothing downstream ever blocks on it.
// Messages are plain words an owner reads after "Your rules file has a problem:" (no "JSON", no codes).
export function parseRules(text) {
  if (text == null || (typeof text === "string" && !text.trim())) return { rules: emptyRules(), warnings: [], error: null, missing: text == null };
  if (typeof text !== "string") return { rules: emptyRules(), warnings: [], error: { message: "it couldn't be read" }, missing: false };
  if (text.length > MAX_RULES_BYTES) return { rules: emptyRules(), warnings: [], error: { message: `it's larger than ${MAX_RULES_BYTES / 1024} KB` }, missing: false };
  let obj;
  try {
    obj = JSON.parse(text);
  } catch (e) {
    const msg = String((e && e.message) || e);
    let line = null;
    const lc = msg.match(/line (\d+)/i);
    const pos = msg.match(/position (\d+)/i);
    if (lc) line = Number(lc[1]);
    else if (pos) line = text.slice(0, Number(pos[1])).split("\n").length;
    return { rules: emptyRules(), warnings: [], error: { message: "it has a mistake in how it's written" + (line ? `, near line ${line}` : ""), line }, missing: false };
  }
  const { rules, warnings } = normalizeRules(obj);
  return { rules, warnings, error: null, missing: false };
}

const ENTRY_KEYS = { use: ["term", "note"], avoid: ["phrase", "instead", "when", "except"], writeAs: ["form", "also", "when"] };
const ordered = (e, keys) => {
  const o = {};
  for (const k of keys) if (e[k] !== undefined) o[k] = k === "except" ? { ...(e.except.pages ? { pages: e.except.pages } : {}), ...(e.except.text ? { text: e.except.text } : {}) } : e[k];
  return o;
};

// Canonical text: fixed key order, one entry per line, so a console save is a small, readable diff.
export function serializeRules(input) {
  const { rules } = normalizeRules(input && input.extra !== undefined ? { ...input.extra, ...stripExtra(input) } : input);
  const lines = ["{", `  "$note": ${JSON.stringify(RULES_NOTE)},`, `  "v": 1,`];
  const list = (key, items, last) => {
    if (!items.length) { lines.push(`  ${JSON.stringify(key)}: []${last ? "" : ","}`); return; }
    lines.push(`  ${JSON.stringify(key)}: [`);
    items.forEach((it, i) => lines.push(`    ${JSON.stringify(it)}${i < items.length - 1 ? "," : ""}`));
    lines.push(`  ]${last ? "" : ","}`);
  };
  list("use", rules.use.map((e) => ordered(e, ENTRY_KEYS.use)));
  list("avoid", rules.avoid.map((e) => ordered(e, ENTRY_KEYS.avoid)));
  list("writeAs", rules.writeAs.map((e) => ordered(e, ENTRY_KEYS.writeAs)));
  const checks = {};
  for (const k of CHECK_KEYS) if (rules.checks[k]) checks[k] = rules.checks[k];
  const extraKeys = Object.keys(rules.extra);
  lines.push(`  "checks": ${JSON.stringify(checks)},`);
  list("rules", rules.rules, !rules.allow.length && !extraKeys.length);
  if (rules.allow.length) list("allow", rules.allow, !extraKeys.length); // only when there is one, so an older file reads back as it was
  extraKeys.forEach((k, i) => lines.push(`  ${JSON.stringify(k)}: ${JSON.stringify(rules.extra[k])}${i < extraKeys.length - 1 ? "," : ""}`));
  lines.push("}");
  return lines.join("\n") + "\n";
}
const stripExtra = (r) => { const { extra, ...rest } = r; return rest; };

// A short, stable id from a rule's content (FNV-1a), so a hand-edited file needs no ids and the console can
// address a rule ("Allow here") by what it says.
export function ruleId(kind, value) {
  const s = kind + "\u0000" + (typeof value === "string" ? value : JSON.stringify(value));
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return kind + "-" + h.toString(36);
}

// ---------------------------------------------------------------------------------------------------------
// Visible text

const NAMED = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", mdash: "—", ndash: "–", hellip: "…", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", copy: "©", reg: "®", trade: "™", laquo: "«", raquo: "»", middot: "·", bull: "•", shy: "", zwj: "", zwnj: "", thinsp: " ", ensp: " ", emsp: " " };
export function decodeEntities(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === "#") {
      const cp = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return cp > 0 && cp < 0x110000 ? String.fromCodePoint(cp) : m;
    }
    const v = NAMED[e.toLowerCase()];
    return v === undefined ? m : v;
  });
}
const squash = (s) => s.replace(/[\s ]+/g, " ").trim();

const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr", "keygen"]);
const SKIP = new Set(["script", "style", "noscript", "template", "svg", "math", "code", "pre", "kbd", "samp", "textarea", "select", "iframe", "object"]);
// Raw-text elements hold text, never markup: a "<b" or a lone quote in an inline script is not a tag. The
// parser jumps straight to the element's own end tag instead of tokenising its body (an analytics snippet's
// JavaScript otherwise swallows its </script> and every word after it on the page goes unread).
const RAW_TEXT = new Set(["script", "style", "textarea", "title", "xmp", "iframe", "noembed", "noframes", "noscript", "plaintext"]);
const INLINE = new Set(["a", "abbr", "b", "bdi", "bdo", "cite", "data", "dfn", "em", "i", "mark", "q", "s", "small", "span", "strong", "sub", "sup", "time", "u", "var", "font", "big", "del", "ins"]);
const HEADING = /^h[1-6]$/;
const EYEBROW_CLASS = /(^|[\s_-])(eyebrow|kicker|overline|pretitle|pre-title|supertitle|tagline)([\s_-]|$)/i;
const META_TEXT = /^(description|og:title|og:description|twitter:title|twitter:description)$/i;

function parseAttrs(s) {
  const a = {};
  const re = /([^\s=/>"']+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>"']+)))?/g;
  let m;
  while ((m = re.exec(s))) a[m[1].toLowerCase()] = decodeEntities(m[2] ?? m[3] ?? m[4] ?? "");
  return a;
}
const words = (s) => s.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w));

// The visible text of a built page, as segments tagged with where they sit: a heading level, the page
// title, a meta description, alt text, an aria-label, a form label, body text, or an eyebrow candidate.
// Skips script/style/code/pre/svg and anything `hidden` or aria-hidden="true". An eyebrow candidate is a
// SECOND segment over text that is also body: rules apply to the body copy, only the eyebrow check to it.
export function segmentsFromHtml(html, { page = null } = {}) {
  const segs = [];
  const stack = []; // {tag, cls, source, depth, text}
  const lastClosed = []; // by depth: the most recently closed element there
  let buf = "";
  let skip = null; // {tag, n}
  const source = () => { for (let i = stack.length - 1; i >= 0; i--) if (stack[i].source) return stack[i].source; return null; };
  const role = () => {
    for (let i = stack.length - 1; i >= 0; i--) {
      if (HEADING.test(stack[i].tag)) return stack[i].tag;
      if (stack[i].tag === "title") return "title";
    }
    return "body";
  };
  const push = (text, r, src) => { const t = squash(text); if (t && /[\p{L}\p{N}]/u.test(t)) segs.push({ text: t, role: r, page, source: src }); };
  const flush = () => { if (buf) { push(buf, role(), source()); buf = ""; } };
  const addText = (t) => {
    buf += t;
    for (const el of stack) el.text += t;
    if (/\S/.test(t)) lastClosed[stack.length] = null; // loose text between siblings breaks "directly before"
  };

  const re = /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<!(?:[^>]*)>|<\/?([a-zA-Z][a-zA-Z0-9:-]*)((?:[^>"']|"[^"]*"|'[^']*')*?)(\/?)>|([^<]+|<)/g;
  let m;
  while ((m = re.exec(html))) {
    const [whole, rawTag, attrStr, selfClose, text] = m;
    if (text !== undefined) { if (!skip) addText(decodeEntities(text)); continue; }
    if (!rawTag) continue; // comment, doctype, CDATA
    const tag = rawTag.toLowerCase();
    const closing = whole[1] === "/";
    const raw = !closing && !selfClose && RAW_TEXT.has(tag);
    const rawEnd = () => {
      const end = new RegExp(`</${tag}(?=[\\s/>])`, "gi");
      end.lastIndex = re.lastIndex;
      const e = end.exec(html);
      return e ? e.index : html.length;
    };
    if (skip) {
      if (raw) { re.lastIndex = rawEnd(); continue; } // its end tag is then read, and ignored, like any other
      if (tag === skip.tag) { if (closing) { if (--skip.n === 0) skip = null; } else if (!selfClose) skip.n++; }
      continue;
    }
    if (closing) {
      const i = stack.map((e) => e.tag).lastIndexOf(tag);
      if (i === -1) continue;
      if (!INLINE.has(tag)) flush();
      while (stack.length > i) {
        const el = stack.pop();
        lastClosed[stack.length] = el;
        lastClosed.length = stack.length + 1;
      }
      continue;
    }
    const attrs = parseAttrs(attrStr || "");
    // Attribute text a visitor reads (or hears): alt, aria-label, placeholder, a button's value, meta text.
    if (attrs["aria-hidden"] !== "true" && !("hidden" in attrs)) {
      if (tag === "img" && attrs.alt) push(attrs.alt, "alt", attrs["data-astro-source-file"] || source());
      if (attrs["aria-label"]) push(attrs["aria-label"], "aria-label", attrs["data-astro-source-file"] || source());
      if ((tag === "input" || tag === "textarea") && attrs.placeholder) push(attrs.placeholder, "label", source());
      if (tag === "input" && /^(submit|button)$/i.test(attrs.type || "") && attrs.value) push(attrs.value, "label", source());
      if (tag === "meta" && attrs.content && META_TEXT.test(attrs.name || attrs.property || "")) push(attrs.content, "meta", null);
    }
    if (VOID.has(tag) || selfClose) { if (tag === "br") addText(" "); else if (!INLINE.has(tag) && tag !== "img") flush(); continue; }
    if (SKIP.has(tag) || "hidden" in attrs || attrs["aria-hidden"] === "true") { if (!INLINE.has(tag)) flush(); skip = { tag, n: 1 }; if (raw) re.lastIndex = rawEnd(); continue; }
    if (!INLINE.has(tag)) flush();
    const depth = stack.length;
    if (/^h[1-3]$/.test(tag)) {
      const prev = lastClosed[depth];
      if (prev && !HEADING.test(prev.tag) && prev.tag !== "img") {
        const t = squash(prev.text);
        const n = words(t).length;
        const hinted = EYEBROW_CLASS.test(prev.cls);
        if (n >= 1 && n <= 8 && /\p{L}/u.test(t) && !/[.!?…]$/.test(t) && (hinted || n <= 6)) {
          segs.push({ text: t, role: "eyebrow", page, source: prev.source || source(), heading: tag, hinted });
        }
      }
    }
    lastClosed.length = depth + 1;
    lastClosed[depth + 1] = null;
    stack.push({ tag, cls: attrs.class || "", source: attrs["data-astro-source-file"] || null, text: "" });
    if (raw) { const stop = rawEnd(); addText(decodeEntities(html.slice(re.lastIndex, stop))); re.lastIndex = stop; } // <title>
  }
  flush();
  // A share title or description usually repeats the page's own: count that text once.
  const heads = new Set();
  return segs.filter((sg) => {
    if (sg.role !== "title" && sg.role !== "meta") return true;
    if (heads.has(sg.text)) return false;
    heads.add(sg.text);
    return true;
  });
}

// Fallback when there is no build: the text of ADDED source lines (a diff's "+" lines, joined). Markup tags
// are stripped (alt and aria-label kept), markdown headings keep their level, and code lines contribute
// only their string literals. Coarser than a build (no components, more false positives), so a report
// made this way says "source mode".
export function segmentsFromSource(text, { file = null, page = null } = {}) {
  const segs = [];
  const md = /\.(md|mdx|markdown)$/i.test(file || "");
  const push = (t, role) => { const s = squash(decodeEntities(t)); if (s && /[\p{L}\p{N}]/u.test(s)) segs.push({ text: s, role, page, source: file }); };
  for (const raw of String(text).split("\n")) {
    const line = raw.replace(/<!--[\s\S]*?-->/g, "");
    if (!line.trim()) continue;
    if (md) {
      const h = line.match(/^\s{0,3}(#{1,6})\s+(.*)$/);
      if (h) { push(h[2].replace(/[*_`]/g, ""), "h" + h[1].length); continue; }
      if (/^\s*(import|export)\s/.test(line)) continue;
      push(line.replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/[*_`>#|]/g, " ").replace(/<[^>]+>/g, " "), "body");
      continue;
    }
    for (const a of line.matchAll(/\b(alt|aria-label)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) push(a[2] ?? a[3], a[1] === "alt" ? "alt" : "aria-label");
    const h = line.match(/<(h[1-6])\b[^>]*>([^<]*)/i);
    if (h) { push(h[2], h[1].toLowerCase()); continue; }
    const looksCode = /^\s*(import|export|const|let|var|function|return|if|for|\}|\{|\/\/|\*)/.test(line) || /[;=]\s*$/.test(line) || /^\s*[\w$."'-]+\s*:\s*["'`]/.test(line);
    if (looksCode) {
      for (const s of line.matchAll(/"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|`((?:[^`\\$]|\\.)*)`/g)) {
        const v = s[1] ?? s[2] ?? s[3] ?? "";
        if (/\s/.test(v.trim()) || /^[A-Z][a-z]/.test(v)) push(v, "body"); // prose, not an identifier
      }
      continue;
    }
    push(line.replace(/<[^>]*>/g, " ").replace(/\{[^}]*\}/g, " "), "body");
  }
  return segs;
}

// ---------------------------------------------------------------------------------------------------------
// The check

const B = "(?<![\\p{L}\\p{N}_])";
const E = "(?![\\p{L}\\p{N}_])";
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const phraseRe = (p) =>
  new RegExp(B + p.trim().split(/\s+/).map((w) => esc(w).replace(/['’]/g, "['’]").replace(/-/g, "[-‐‑]")).join("[\\s\\u00a0]+") + E, "giu");

const CONTRACTIONS = ["don't", "can't", "won't", "isn't", "aren't", "wasn't", "weren't", "doesn't", "didn't", "haven't", "hasn't", "hadn't", "shouldn't", "wouldn't", "couldn't", "mustn't", "needn't", "shan't", "ain't", "I'm", "I've", "I'll", "I'd", "you're", "you've", "you'll", "you'd", "we're", "we've", "we'll", "we'd", "they're", "they've", "they'll", "they'd", "it's", "it'll", "that's", "that'll", "there's", "here's", "what's", "who's", "where's", "how's", "let's", "he's", "she's", "he'll", "she'll", "he'd", "she'd", "y'all"];
const CONTRACTION_RE = new RegExp(B + "(" + CONTRACTIONS.map((c) => esc(c).replace(/'/g, "['’]")).join("|") + ")" + E, "giu");

const globRe = (g) => new RegExp("^" + g.split("*").map(esc).join(".*") + "$");
const pageMatches = (pages, page) => !!page && pages.some((g) => globRe(g).test(page) || globRe(g.replace(/\/$/, "")).test(page.replace(/\/$/, "")));
const fold = (s) => s.toLowerCase().replace(/’/g, "'").replace(/[\s ]+/g, " ");

// Where in `text` an allowed snippet covers [at, at+len). Case- and apostrophe-insensitive.
function covered(text, at, len, snippets) {
  const t = fold(text);
  for (const sn of snippets) {
    const s = fold(squash(sn));
    if (!s) continue;
    let i = t.indexOf(s);
    while (i !== -1) {
      if (i <= at && at + len <= i + s.length) return true;
      i = t.indexOf(s, i + 1);
    }
  }
  return false;
}
const allowKey = (rule, word, text) => [rule, (word || "").toLowerCase(), fold(text)].join("\u0000");

// The passage a finding sits in, as "Allow here" records it and the check compares it: the sentence around the
// match, or the whole text for a rule about the whole text (a headline's length, an eyebrow). Never longer than
// an `allow` entry may hold: a longer sentence is cut to whole words around the match, always the same way.
export function passageOf(kind, text, at = 0, len = 0) {
  if (kind === "headlineMaxWords" || kind === "noEyebrow") return text.slice(0, LEN.text).trim();
  let a = 0, b = text.length;
  for (const m of text.matchAll(/[.!?…]+["”’)\]]*(?=\s|$)/g)) {
    const e = m.index + m[0].length;
    if (e <= at) { a = e; continue; }
    if (e >= at + len) { b = e; break; }
  }
  if (b - a > LEN.text) {
    const half = Math.max(0, Math.floor((LEN.text - len) / 2));
    if (at - half > a) { const sp = text.indexOf(" ", at - half); a = sp === -1 || sp > at ? at : sp; }
    if (at + len + half < b) { const sp = text.lastIndexOf(" ", at + len + half); b = sp < at + len ? at + len : sp; }
  }
  return text.slice(a, b).trim().slice(0, LEN.text);
}
const context = (text, at, len) => {
  const a = Math.max(0, at - 40), b = Math.min(text.length, at + len + 40);
  return (a > 0 ? "…" : "") + text.slice(a, b) + (b < text.length ? "…" : "");
};

export const ruleLabel = (f) => {
  switch (f.kind) {
    case "avoid": return `Avoid “${f.rule}”` + (f.instead ? ` (use “${f.instead}”)` : "");
    case "writeAs": return `Write it as “${f.rule}”`;
    case "emDash": return "No em dashes";
    case "exclamation": return "No exclamation marks";
    case "contractions": return "No contractions";
    case "headlineMaxWords": return `Headlines: ${f.rule} words at most`;
    case "noEyebrow": return "No eyebrow text above headings";
    default: return f.kind;
  }
};

// Every place `segments` break `rules`. Pure; each finding names its rule, its severity, the matched
// text, a little context, and where it sits (role, page, source file when the build stamped one).
export function checkSegments(rules, segments) {
  const out = [];
  if (!rules) return out;
  const avoid = rules.avoid.map((a) => ({ a, re: phraseRe(a.phrase), id: ruleId("avoid", a.phrase.toLowerCase()) }));
  // Longest form first, so "Veteran's" claims its match before "Veteran" does.
  const writeAs = rules.writeAs.map((w) => ({ w, forms: [w.form, ...(w.also || [])].sort((a, b) => b.length - a.length).map((f) => ({ f, re: phraseRe(f) })), id: ruleId("writeAs", w.form.toLowerCase()) }));
  const c = rules.checks || {};
  const allow = new Set((rules.allow || []).map((e) => allowKey(e.rule, e.word, e.text)));
  const word = (f) => (f.kind === "avoid" || f.kind === "writeAs" ? f.rule : "");
  for (const seg of segments) {
    const base = { role: seg.role, page: seg.page ?? null, source: seg.source ?? null };
    const mine = [];
    const add = (f, at, len) => {
      if (allow.size && allow.has(allowKey(f.kind, word(f), passageOf(f.kind, seg.text, at, len)))) return;
      mine.push({ ...f, ...base, at, context: context(seg.text, at, len), segment: seg.text });
    };
    checkOne(seg, add);
    out.push(...mine.sort((a, b) => a.at - b.at)); // reading order within a segment (a stable sort keeps ties)
  }
  return out;

  function checkOne(seg, add) {
    if (seg.role === "eyebrow") {
      if (c.noEyebrow) add({ kind: "noEyebrow", id: ruleId("check", "noEyebrow"), severity: "review", rule: "", match: seg.text, heading: seg.heading }, 0, seg.text.length);
      return;
    }
    for (const { a, re, id } of avoid) {
      re.lastIndex = 0;
      for (const m of seg.text.matchAll(re)) {
        if (a.except && a.except.pages && pageMatches(a.except.pages, seg.page)) continue;
        if (a.except && a.except.text && covered(seg.text, m.index, m[0].length, a.except.text)) continue;
        add({ kind: "avoid", id, severity: a.when ? "review" : "breaks", rule: a.phrase, match: m[0], ...(a.instead ? { instead: a.instead } : {}), ...(a.when ? { when: a.when } : {}) }, m.index, m[0].length);
      }
    }
    for (const { w, forms, id } of writeAs) {
      const hits = new Set();
      for (const { f, re } of forms) {
        for (const m of seg.text.matchAll(re)) {
          if (hits.has(m.index)) continue;
          hits.add(m.index);
          const got = m[0].replace(/’/g, "'").replace(/\s+/g, " ");
          if (got === f.replace(/’/g, "'")) continue;
          if (got === got.toUpperCase() && got !== got.toLowerCase()) continue; // ALL CAPS keeps every capital
          for (let i = m.index; i < m.index + m[0].length; i++) hits.add(i);
          add({ kind: "writeAs", id, severity: w.when ? "review" : "breaks", rule: w.form, match: m[0], instead: f, ...(w.when ? { when: w.when } : {}) }, m.index, m[0].length);
        }
      }
    }
    if (c.emDash) {
      for (const m of seg.text.matchAll(/—|―|\s–\s|\s--\s/g)) {
        const t = m[0].trim(), at = m.index + m[0].indexOf(t);
        add({ kind: "emDash", id: ruleId("check", "emDash"), severity: "breaks", rule: "", match: t }, at, t.length);
      }
    }
    if (c.exclamation) {
      for (const m of seg.text.matchAll(/!+/g)) add({ kind: "exclamation", id: ruleId("check", "exclamation"), severity: "breaks", rule: "", match: m[0] }, m.index, m[0].length);
    }
    if (c.contractions) {
      for (const m of seg.text.matchAll(CONTRACTION_RE)) add({ kind: "contractions", id: ruleId("check", "contractions"), severity: "breaks", rule: "", match: m[0] }, m.index, m[0].length);
    }
    const h = c.headlineMaxWords;
    if (h && /^h[1-6]$/.test(seg.role) && h.levels.includes(Number(seg.role[1]))) {
      const n = words(seg.text).length;
      if (n > h.n) add({ kind: "headlineMaxWords", id: ruleId("check", "headlineMaxWords"), severity: "breaks", rule: String(h.n), match: seg.text, words: n }, 0, seg.text.length);
    }
  }
}

// One string (the inline editor's warning): the text an owner just typed, in the role it will have.
export const checkText = (rules, text, role = "body") => checkSegments(rules, [{ text: squash(String(text || "")), role }]);

// A normalized view of text for "did this job add it?": tags stripped, entities decoded, case and
// apostrophes folded, whitespace collapsed.
export const foldText = (s) => fold(squash(decodeEntities(String(s || "").replace(/<[^>]*>/g, " "))));

// Source lines as a reader meets them, to hand to introduced(): each tag gives way to the words in its attributes
// (an image's description, a component's title="…"), which foldText would drop along with the tag. Attributes that
// hold no words for anyone (class, href, data-…) are dropped.
const NOT_COPY = /^(?:class(?:name|:list)?|id|for|href|src|srcset|sizes|media|style|rel|target|type|role|name|property|http-equiv|width|height|loading|decoding|fetchpriority|slot|lang|dir|method|action|viewbox|d|fill|(?:xmlns|stroke|is|client|set|define|transition|on|data-).*|aria-(?!label$|description$|roledescription$|valuetext$|placeholder$).*)$/i;
export function copyOf(source) {
  const said = [];
  const text = String(source || "").replace(/<[a-z!/][^<>]*>/gi, (tag) => {
    for (const m of tag.matchAll(/([\w:.-]+)\s*=\s*\{?\s*(?:"([^"]*)"|'([^']*)'|`([^`]*)`)/g)) if (!NOT_COPY.test(m[1])) said.push(m[2] ?? m[3] ?? m[4]);
    return "\n";
  });
  return said.length ? text + "\n" + said.join("\n") : text;
}

// The same without its spaces: markup in the source puts one where the page has none ("real—<em>and</em>").
const tightText = (s) => foldText(s).replace(/\s+/g, "");

// Keep the findings a job INTRODUCED: those whose matched words sit in the lines it added. Problems the
// page already had never set off a fix. A finding counts when the match with a word of context on each
// side appears in the added text. Failing that it may count `loose` (the context fell across an
// unchanged line), but only as many loose ones per rule and match as the added text has occurrences left
// over after the tight ones, so a word the job added once never drags in the page's older uses of it. Pass
// the `rules` too, and the uses inside a sentence they allow are not left over either: those were never
// findings, so nothing else here could account for them (ADR-0219).
// A headline counts when any three words of it in a row were added.
export function introduced(findings, addedText, rules = null) {
  const added = foldText(addedText);
  if (!added) return [];
  const addedTight = tightText(addedText);
  const out = [];
  const loose = new Map(); // rule|match → [findings]
  const tight = new Map(); // rule|match → count
  const occurrences = (needle, text = added) => { let n = 0, i = text.indexOf(needle); while (needle && i !== -1) { n++; i = text.indexOf(needle, i + needle.length); } return n; };
  const allowed = (f, match) => ((rules && rules.allow) || []).reduce((n, a) => {
    if (a.rule !== f.kind || (a.word !== undefined && fold(a.word) !== fold(f.rule))) return n;
    const text = foldText(a.text);
    return n + occurrences(text) * occurrences(match, text);
  }, 0);
  for (const f of findings) {
    const seg = f.segment || f.match || "";
    if (f.kind === "headlineMaxWords" || f.kind === "noEyebrow") {
      const w = words(seg);
      let hit = false;
      for (let i = 0; i + Math.min(3, w.length) <= w.length && !hit; i++) hit = added.includes(foldText(w.slice(i, i + 3).join(" ")));
      if (hit) out.push(f);
      continue;
    }
    const end = f.at + f.match.length;
    const before = (seg.slice(Math.max(0, f.at - 80), f.at).match(/\S*[\p{L}\p{N}]\S*(?:\s+[^\s\p{L}\p{N}]+)*\s*$/u) || [""])[0];
    const after = (seg.slice(end, end + 80).match(/^\s*(?:[^\s\p{L}\p{N}]+\s+)*\S*[\p{L}\p{N}]\S*/u) || [""])[0];
    const near = tightText(before + seg.slice(f.at, end) + after);
    const key = f.id + "|" + foldText(f.match);
    if (addedTight.includes(near)) { out.push(f); tight.set(key, (tight.get(key) || 0) + 1); }
    else if (added.includes(foldText(f.match))) { if (!loose.has(key)) loose.set(key, []); loose.get(key).push(f); }
  }
  for (const [key, list] of loose) {
    const match = key.slice(key.indexOf("|") + 1);
    const left = occurrences(match) - (tight.get(key) || 0) - allowed(list[0], match);
    for (const f of list.slice(0, Math.max(0, left))) out.push({ ...f, loose: true });
  }
  return out;
}

// Findings as markdown, for a PR body's "Voice" section and a job note. Grouped by rule.
export function formatFindings(findings, { max = 30 } = {}) {
  if (!findings.length) return "";
  const groups = new Map();
  for (const f of findings) {
    const k = f.id + "|" + f.severity;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(f);
  }
  const lines = [];
  let n = 0;
  for (const list of groups.values()) {
    const f0 = list[0];
    lines.push(`- **${ruleLabel(f0)}**${f0.severity === "review" ? " (needs a judgement call" + (f0.when ? `: allowed ${f0.when.replace(/^allowed\s+/i, "")}` : "") + ")" : ""}`);
    for (const f of list) {
      if (n++ >= max) break;
      const where = [f.page, f.role !== "body" ? f.role : null].filter(Boolean).join(", ");
      lines.push(`  - “${f.context.replace(/\s+/g, " ")}”${where ? ` (${where})` : ""}`);
    }
    if (n >= max) { lines.push(`- …and ${findings.length - max} more`); break; }
  }
  return lines.join("\n");
}

// ---------------------------------------------------------------------------------------------------------
// The tone file (reference/voice-and-tone.md) and the words people wrote there before the console existed

// `## ` sections, with the platform's skeleton rule: a section whose body minus HTML comments is blank is
// empty, and a file whose sections are all empty is the untouched seed.
export function toneSections(md) {
  const text = String(md || "");
  const parts = text.split(/^## +/m);
  const sections = parts.slice(1).map((part) => {
    const nl = part.indexOf("\n");
    const heading = (nl === -1 ? part : part.slice(0, nl)).trim();
    const raw = nl === -1 ? "" : part.slice(nl + 1);
    const body = raw.replace(/<!--[\s\S]*?-->/g, "").trim();
    return { heading, raw, body, empty: !body };
  });
  return { preamble: parts[0], sections, skeleton: sections.every((s) => s.empty) };
}

// Replace one section's body (matched by heading, case-insensitive), keeping every other byte. A heading
// that isn't there is appended. The body replaces the section's prompt comment too; an empty body leaves
// the heading over nothing, which the skeleton rule reads as empty.
export function setToneSection(md, heading, body) {
  const text = String(md || "");
  const lines = text.split("\n");
  const want = heading.trim().toLowerCase();
  const start = lines.findIndex((l) => /^## +/.test(l) && l.replace(/^## +/, "").trim().toLowerCase() === want);
  const block = String(body || "").replace(/\r\n/g, "\n").trim();
  if (start === -1) {
    const tail = text.endsWith("\n") || !text ? "" : "\n";
    return text + tail + (text ? "\n" : "") + `## ${heading.trim()}\n` + (block ? block + "\n" : "");
  }
  let end = lines.findIndex((l, i) => i > start && /^## +/.test(l));
  if (end === -1) end = lines.length;
  const out = [...lines.slice(0, start + 1), ...(block ? block.split("\n") : []), ...(end < lines.length ? [""] : []), ...lines.slice(end)].join("\n");
  return end === lines.length && !out.endsWith("\n") ? out + "\n" : out;
}

const LEGACY_AVOID = /^(words and phrases (we|to) avoid|things to avoid|words to avoid|sounds like ai|avoid|banned|never (say|write|use))/i;
const LEGACY_USE = /^(words and phrases we (love|use)|words we (love|use)|words to use)/i;

// The list in a prose section: quoted strings if there are any, else one item per bullet, line, comma or
// semicolon, short ones only (a sentence is advice, not a word). Ported from stealthconsulting's QA gate.
export function listFromSection(body) {
  if (!body) return [];
  const quoted = [...body.matchAll(/["“]([^"”]{1,60})["”]/g)].map((m) => m[1].trim());
  const items = quoted.length
    ? quoted
    : body
        .split(/\n|,|;/)
        .map((s) => s.replace(/^[\s\-*•\d.)]+/, "").replace(/\s*\(.*?\)\s*$/, "").replace(/[.!]+$/, "").trim())
        .filter((s) => s && words(s).length <= 4 && !/^(e\.g\.|no |not |don'?t )/i.test(s));
  const seen = new Set();
  return items.filter((s) => { const k = s.toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; });
}

// What the tone file's prose lists would become as rules: the avoid and use sections, parsed. The console
// shows these for the owner to confirm; nothing converts on its own.
export function legacyLists(md) {
  const { sections } = toneSections(md);
  const avoid = [], use = [], from = [];
  for (const s of sections) {
    if (s.empty) continue;
    if (LEGACY_AVOID.test(s.heading)) { avoid.push(...listFromSection(s.body)); from.push(s.heading); }
    else if (LEGACY_USE.test(s.heading)) { use.push(...listFromSection(s.body)); from.push(s.heading); }
  }
  const uniq = (l) => [...new Set(l.map((x) => x.toLowerCase()))].map((k) => l.find((x) => x.toLowerCase() === k));
  return { avoid: uniq(avoid), use: uniq(use), from };
}
