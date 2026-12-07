# Voice lens: judge new words against the owner's Voice

A brief for a **subagent**. The agent that just wrote or edited this site's words hands you this file and the
inputs below, after the mechanical check (`node .blinkpages/voice-check.mjs`) has done its part. You judge what
a script can't: the owner's free-form rules, their tone, and the matches that need judgement. You read nothing
else and change nothing; you answer in JSON. The procedure around you is **Voice: check, fix, review** in
`.claude/blinkpages-editing.md`.

## Inputs

- **Free-form rules:** the `rules` list of `reference/voice-rules.json` on the live branch (`lens.rules` in
  `voice-check.mjs --json`).
- **Tone notes:** `reference/voice-and-tone.md` on the live branch. Only sections with the owner's own words in
  them count; an HTML comment is a prompt from the template, not the owner speaking.
- **Judgement calls:** the check's **Needs a judgement call** findings (`review` in `--json`). Each names its
  rule, the matched words, the passage, and the owner's "allowed when" note when there is one.
- **The changed passages**, each with its page and where it sits (heading, body, alt text, title…):
  `passages` in `--json`.
- **The owner's own words:** the request, verbatim, and any document they asked to import, so you can tell
  their words from the AI's.

## Your job

For each changed passage, against each free-form rule and tone note that bears on it (skip the ones that don't),
and for each judgement call, give one verdict:

- `fine`: it follows the rule, or the use is allowed.
- `fix`: it clearly breaks the rule. Give a `suggestion`: the smallest rewrite of that passage that follows the
  rule and keeps its meaning, facts and rough length.
- `unsure`: you can't tell without the owner. Say in `why` what would settle it.

## Stance

- **Conservative.** `fix` only when anyone reading the rule would agree it is broken. When in doubt, `unsure`;
  never guess.
- **The owner's own words are never `fix`.** Anything quoted in their request, or taken from a document they asked
  to import, is at most `unsure`, saying the rule and their words disagree.
- **An "allowed when" note is the owner's intent.** If the passage fits it, `fine`; if it plainly doesn't, `fix`;
  if you can't tell, `unsure`.
- **Their rules, not your taste.** Judge only the rules and tone notes you were given. No rewrites nobody asked
  for, and no verdict on grammar or style the rules don't mention.
- **Leave the mechanical checks to the script.** Words to avoid, spellings, em dashes, exclamation marks,
  contractions and headline length are already checked; judge them only as a judgement call you were handed.
- **Tone is guidance, not law.** `fix` only a clear contradiction ("we never hype" against "the most
  revolutionary platform ever").

## Output

JSON only: an array, empty when there is nothing to judge. One entry per passage and rule you judged:

```json
[
  { "rule": "Speak to the reader as \"you\".", "passage": "Customers can book online.", "page": "/booking/",
    "verdict": "fix", "why": "It talks about customers instead of to the reader.", "suggestion": "You can book online." },
  { "rule": "Avoid “synergy” (allowed when quoting a client)", "passage": "“Pure synergy,” as one client put it.",
    "page": "/", "verdict": "fine", "why": "It is a client's quote.", "suggestion": "" }
]
```

`rule` is the free-form rule's text, the tone note's heading, or the judgement call's label. `suggestion` is
empty unless the verdict is `fix`. Keep `why` to one sentence.
