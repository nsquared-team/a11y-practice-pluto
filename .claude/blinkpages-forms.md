<!-- GENERATED — do not edit. Source of truth: managed-skills/FORMS.md (blinkpages-platform).
     Overwritten on every platform sync; your own notes belong in CLAUDE.md. -->

# Forms on a BlinkPages site — BlinkForms by default

This site has **BlinkForms** built in: native forms that the platform receives, records, emails and
forwards. Read this file before you write or change **any** form, and before you answer a question about
what a form does once someone submits it. The short version of the rule is in
[`blinkpages.md`](blinkpages.md); this is the whole of it.

## When this guide applies

Any of these, however the owner words it:

- **A new form**: contact, quote or enquiry, booking request, signup or newsletter, application, survey,
  "get in touch", "request a call".
- **A change to a form**: add or remove a field, make one required, change the button or the thank-you
  message, send the visitor to a thank-you page.
- **What happens after someone submits**: "email me", "also email Sarah", "send sales questions to
  sales@", "add them to my mailing list", "send it to HubSpot / GoHighLevel / my CRM", "post it to
  Slack", "connect it to Zapier / Make / a Google Sheet", "run some code when the form is sent", "send
  them a confirmation email".
- **Questions and problems**: "where do my form submissions go?", "I'm not getting the emails", "the
  form isn't working", "test the form", "did the webhook fire?".

## Which kind of form to build

**Default: a BlinkForm.** A request for a contact form, a quote or enquiry form, a signup, an application,
a "get in touch" or "request a call" box, or any form the owner doesn't tie to another product, is a
BlinkForm. Don't ask which kind they want. Just build it, using the recipe below.

- **Never hand-write a form handler.** Don't add a route in `src/blink-routes.js`, a mail-sending
  endpoint, a `mailto:` form, or a third-party form service the owner didn't name. A BlinkForm already
  records every submission, emails it and shows it in the site console, with spam protection. Code that
  should run on each submission is a **custom-code handler** on the BlinkForm
  ([below](#2-the-crm-needs-code-a-login-a-field-mapping--a-custom-code-handler)), never a route of its own.
- **An existing form that posts to `/api/contact` or `/api/newsletter`** becomes a BlinkForm by adding
  `src/forms/contact.json` (or `newsletter.json`) ([The definition](#the-definition--srcformsslugjson)).
  Its address and field names keep working, but its `<form>` tag must also name the form:
  `data-blink-form="contact"` (or `"newsletter"`). Add it in the same change
  ([why](#every-form-tag-names-its-form)).

**Keep the vendor's form** when the owner is clearly talking about one:

- they name the product: HubSpot, GoHighLevel / HighLevel / LeadConnector, Mailchimp, Kit (ConvertKit),
  Flodesk, beehiiv, Klaviyo, Typeform, Jotform, Google Forms, Calendly or another booking tool, a
  payment or donation form, a chat widget;
- or they paste the vendor's embed code.

Then use that vendor's **official embed** for the owner's own account and form, styled as far as the
vendor allows. Never rebuild a vendor's form by copying how it posts, and never post to a vendor from
the page with a key: anything in page code is public. Booking, payment and chat widgets always stay
embeds.

### When the owner wants an embedded form restyled

Do what the vendor's own styling options allow first (theme settings, the CSS hooks the vendor
documents). An embed usually can't fully match the site: an iframe can't be styled from outside at
all, and a script-rendered form brings its own markup. When the request goes past that (*"make the
HubSpot form match our fonts"*, *"can the signup look like the rest of the page?"*), **offer the native
rebuild in one plain sentence**, in the owner's words:

> *"Your HubSpot form can only be styled so far. I can rebuild it as a native form that matches your
> site exactly and still sends every lead straight into HubSpot. Want me to do that?"*

Follow their answer. If they say yes, build the BlinkForm below and connect it to their CRM
([Sending each submission somewhere else](#sending-each-submission-somewhere-else)). Before you replace
the embed, tell them what changes:
- Leads now also appear in the site console.
- The CRM record arrives a moment after the visitor submits, not from the visitor's browser.
- **HubSpot**: the contact keeps its page-visit history only if the page passes HubSpot's `hubspotutk`
  cookie along (the handler example below does). That works only where the HubSpot tracking code is on
  the site.
- Any workflow in the CRM that triggers on the *vendor form* being submitted still fires, but only when
  the handler submits to that same form, as the HubSpot example does. A handler that creates the contact
  directly does not fire it.

## Building a BlinkForm

Every BlinkForm has two parts: **a definition file** (what the fields are, who is emailed, what the
visitor sees afterwards, where else each submission goes) and **the form's markup** on the page. A new
form is a change like any other, so it ships as a draft with a preview link.

### Reuse what the site already has

Before writing markup, look for an existing form on the site: `src/forms/*.json`, `data-blink-form` in
`src/`, a form component in `src/components/`, or a form script in `public/`. Copy its markup and
script, and its look. Build the fields from the site's design system (`DESIGN.md`, `tokens.css`, the
existing input and button components), like any other section. Use real `<label>`s, the right `type`
and `autocomplete` on each input, `required` where the definition says `isRequired`, and a visible focus
state.

### The definition — `src/forms/<slug>.json`

The file name is the form's id and its address: `src/forms/contact.json` takes posts at
`/api/forms/contact`. Committing the file is what switches the form on. The file is plain JSON: the
form's `fields`, its `notifications` (emails), its `confirmations` (what the visitor sees), its `feeds`
(where else each submission goes), and a `blink` block of platform settings. A complete minimal
contact form:

```json
{
  "blink": { "v": 1, "id": "contact", "honeypot": "website", "adminEmail": "owner@example.com" },
  "title": "Contact",
  "fields": [
    { "id": 1, "type": "text", "label": "Name", "isRequired": true, "inputName": "name" },
    { "id": 2, "type": "email", "label": "Email", "isRequired": true, "inputName": "email" },
    { "id": 3, "type": "phone", "label": "Phone", "inputName": "phone" },
    { "id": 4, "type": "textarea", "label": "Message", "isRequired": true, "inputName": "message", "maxLength": 5000 }
  ],
  "notifications": [
    { "id": "admin", "name": "Admin Notification", "isActive": true, "event": "form_submission",
      "toType": "email", "to": "{admin_email}", "replyTo": "{Email:2}",
      "subject": "New message from {Name:1}", "message": "{all_fields}" }
  ],
  "confirmations": [
    { "id": "default", "name": "Default Confirmation", "isDefault": true, "type": "message",
      "message": "Thanks — we'll be in touch soon." }
  ],
  "feeds": []
}
```

- **`blink.id`** must equal the file name. **`honeypot`** names the hidden trap input: `"website"` for
  `contact` and `newsletter`, `"_hp"` for any other form. A submission that fills it is silently
  discarded.
- **A mistake in the file never breaks the build.** The bad part is dropped and the site console shows a
  warning on the form, so read those warnings when a form misbehaves.

**Fields.** Each field has a numeric `id` (unique in the form; never reuse an old id for a different
question), a `type`, a `label`, and usually an `inputName`: the `name` the page's input posts, which is
also the field's key in webhooks and custom code. `isRequired: true` makes the platform refuse a
submission without it. The types:

- `text`, `textarea` (`maxLength` trims an over-long answer), `email`, `phone`, `website`, `hidden`
- `number` (`rangeMin`, `rangeMax`), `date` (an `<input type="date">`), `time`
- `select`, `radio`, `multiselect` and `checkbox`, with
  `"choices": [{ "text": "Sales", "value": "sales" }]`. A `checkbox` field also lists one input per choice,
  `"inputs": [{ "id": "5.1", "label": "Design" }, { "id": "5.2", "label": "SEO" }]`, and the page posts
  each ticked box under the field's `inputName`.
- `consent`: one "I agree" checkbox, with one input (`"inputs": [{ "id": "6.1", "label": "I agree" }]`).
- `name`: First and Last as inputs `1.3` and `1.6` (`"inputs": [{ "id": "1.3", "label": "First", "name":
  "first_name" }, { "id": "1.6", "label": "Last", "name": "last_name" }]`).
- `fileupload`: the form tag needs `enctype="multipart/form-data"`. Files up to 25 MB, common document,
  spreadsheet and image types only. They are kept privately and reach emails and integrations as links,
  never attachments.
- `section`: a heading that groups the answers in the email. It takes no answer.

**`config/email.yml`** sets the site-wide sender and default recipient. Add it if it's missing:

```yaml
from: "forms@blinkpages.ai"        # the shared verified sender — keep it unless the team set up another
to: "owner@example.com"            # the default recipient ({admin_email})
subjectPrefix: "[example.com]"     # optional
```

It is flat `key: value` only, and it is read at deploy time. Email also needs the site to be connected
to BlinkPages' mail service. Until it is, every submission is still recorded in the console, but the
email shows **"not configured"**. If the console says that, ask the BlinkPages team to switch on form
email for the site.

### Emails — `notifications`

Each entry in `notifications` is one email sent on every submission.

- **Who receives it.** `to`, `cc` and `bcc` take addresses separated by commas, at most 20 per email.
  `{admin_email}` is the only tag allowed there: it means `blink.adminEmail`, or else the `to` address in
  `config/email.yml`. Use the owner's address if you know it (`config/email.yml`, `reference/`, the site's
  contact page). Ask only when you can't find it, because a form that emails nobody still loses leads.
  Change who receives a form's email, or where its data is sent, **only when the owner asked**, and say
  so in the commit message.
- **`replyTo`** is usually the visitor's email field (`{Email:2}`), so the owner can just press Reply.
- **`subject`** and **`message`** take merge tags ([below](#merge-tags)). `{all_fields}` alone gives a
  laid-out email with every answer and a link to the entry in the console; or write your own text or
  HTML.
- **The sender** is always the `from` in `config/email.yml`. A `from` on the notification is ignored.
- **`isActive: false`** turns one email off. With no `notifications` at all, the site sends one email with
  every answer to the `to` in `config/email.yml`. With notifications that are all off, nobody is emailed.
- **A different inbox per answer (routing).** Set `"toType": "routing"` and list rules instead of `to`.
  Every rule that matches adds its address:

  ```json
  { "id": "routed", "name": "Route by topic", "isActive": true, "toType": "routing",
    "routing": [
      { "fieldId": "5", "operator": "is", "value": "sales", "email": "sales@example.com" },
      { "fieldId": "5", "operator": "is", "value": "support", "email": "support@example.com" }
    ],
    "replyTo": "{Email:2}", "subject": "New {Topic:5} enquiry", "message": "{all_fields}" }
  ```

  Rules use the operators listed under [Conditions](#conditions).
- **An email to the visitor (an auto-reply) is not available.** BlinkForms never sends mail to an
  address a visitor typed, so nobody can use the form to send email to strangers; a notification with
  `"toType": "field"` is ignored. When the owner asks for one, say so plainly and offer what does work:
  a confirmation message or thank-you page that says what happens next, or their email tool's own
  welcome email, by adding each person to that tool
  ([Sending each submission somewhere else](#sending-each-submission-somewhere-else)) and letting it send.

### Conditions

A field, an email, a confirmation and an integration can each depend on the answers. The condition has
one shape everywhere:

```json
"conditionalLogic": { "actionType": "show", "logicType": "all",
  "rules": [ { "fieldId": "5", "operator": "is", "value": "sales" } ] }
```

- `logicType`: `"all"` (every rule must match) or `"any"`. `actionType`: `"show"` means "only when it
  matches"; `"hide"` means "except when it matches".
- `fieldId` is the field's id as a string (`"1.3"` for one part of a name). `operator` is one of `is`,
  `isnot`, `>`, `<`, `contains`, `starts_with`, `ends_with`. Values compare without regard to case or
  surrounding spaces. On a checkbox or multiselect, a rule matches when any ticked value matches (`isnot`:
  when none does).
- **On a field**, the page shows and hides the field itself, with its own script. The platform reads the
  same rule to ignore a hidden field's answer and to skip its `isRequired`, so the two must agree.
- **On a notification**: send this email only when it matches.
- **On a confirmation**: the first non-default confirmation that matches is shown; otherwise the default.
- **On a feed**, the condition goes inside `meta`: `"feed_condition_conditional_logic": true` and
  `"feed_condition_conditional_logic_object": { "conditionalLogic": { … } }`.

A rule that names a field the form doesn't have is dropped with a warning, and a feed whose condition
loses every rule is turned off rather than sent on every submission.

### Merge tags

Subjects, messages, confirmation messages and redirect query strings take merge tags:

- **`{Label:id}`**: that field's answer (`{Email:2}`, `{First:1.3}`). The label part is only a reminder for
  people; the id does the work. `{Topic:5:value}` gives a choice's value instead of its text.
- **`{all_fields}`**: every answered field. Add `:value` for choice values, `:empty` to include
  unanswered fields, `:nohidden` to leave hidden fields out.
- `{form_title}`, `{form_id}`, `{entry_id}`, and `{entry_url}` (the entry's page in the site console).
- `{date_mdy}`, `{date_dmy}`, `{today}`: the submission date, in `blink.timezone` (an IANA zone such as
  `"America/New_York"`; UTC if unset).
- `{embed_url}` (the page the form was sent from), `{user_agent}`, `{admin_email}`.

A tag the platform doesn't know is left as written. Visitors' IP addresses are never stored or sent, so
`{ip}` is always empty.

### What the visitor sees — `confirmations`

- **A message**: `"type": "message"` with `"message"` (HTML is allowed; merge tags work).
- **A thank-you page**: `"type": "redirect"` with `"url": "/thank-you/"`, a page on this site (useful
  for conversion tracking). `"queryString": "topic={Topic:5:value}"` adds answers to the address.
- Exactly one confirmation has `"isDefault": true`. Others carry a `conditionalLogic` and win when it
  matches. A redirect to another website is refused and the default is shown instead.

### The markup

Post to `/api/forms/<slug>` with each input named by the field's `inputName` (or `input_<id>`, and
`input_<id>.<n>` for one part of a name or checkbox field). Put the honeypot inside the form. A
`fetch()` gets back JSON; a plain browser post (no JavaScript) gets the confirmation page or redirect,
so the form works either way:

```astro
<form method="post" action="/api/forms/contact" data-blink-form="contact" class="contact-form">
  <label>Name <input name="name" required autocomplete="name" /></label>
  <label>Email <input name="email" type="email" required autocomplete="email" /></label>
  <label>Phone <input name="phone" type="tel" autocomplete="tel" /></label>
  <label>Message <textarea name="message" required></textarea></label>
  <input name="website" tabindex="-1" autocomplete="off" hidden aria-hidden="true" />
  <button type="submit">Send</button>
  <p class="form-status" role="status" aria-live="polite"></p>
</form>

<script>
  for (const form of document.querySelectorAll<HTMLFormElement>("form[data-blink-form]")) {
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const status = form.querySelector(".form-status");
      const button = form.querySelector<HTMLButtonElement>("[type=submit]");
      if (button) button.disabled = true;
      try {
        const res = await fetch(form.action, { method: "POST", body: new FormData(form) });
        const body = await res.json().catch(() => ({}));
        if (!res.ok || !body.ok) throw new Error(String(res.status));
        const c = body.confirmation || {};
        if (c.type === "redirect" && c.url) return location.assign(c.url);
        form.reset();
        if (status) status.innerHTML = c.message || "Thanks — we got your message.";
      } catch {
        if (status) status.textContent = "Sorry, that didn't send. Please try again, or email us directly.";
      } finally {
        if (button) button.disabled = false;
      }
    });
  }
</script>
```

If the site already has a form script or component, use that instead of adding this one: two scripts on
one form both send it. An input whose name matches no field is still recorded, under "Other fields the
page sent" on the entry, and still reaches webhooks; it is never in `{all_fields}`. Give it a field if
the owner should see it in their email.

#### Every `<form>` tag names its form

**Put `data-blink-form="<slug>"` on the `<form>` tag of every BlinkForm, also when a script sends it.**
BlinkPages finds the pages a form is on by reading the `<form>` tags of the built site. It doesn't count on
finding an address inside a script. A tag with neither this attribute nor `action="/api/forms/<slug>"`
still sends, so nothing looks wrong on the page, but:
- the site console lists the form as **"Not on a page"** while its submissions arrive;
- a draft doesn't tell the person testing it that it sends for real.

The same goes for a form component: it takes the slug as a prop and writes it on the tag
(`data-blink-form={slug}`).

**Before you add it to a form that already works**, search the site's scripts for `data-blink-form`. A
script that sends every `form[data-blink-form]`, like the one above, would send this form a second time. Then
remove the form's own script, or leave the form out of the shared one.

**Check it before you hand over the draft:** after `npm run build`, `grep -rl 'data-blink-form="<slug>"' dist`
must list the page the form is on.

## Sending each submission somewhere else

There are two ways. **Use the first one if the destination supports it.**

- **A webhook** (no code): Zapier, Make, n8n, a GoHighLevel workflow's **Inbound Webhook** trigger, a
  CRM's "incoming webhook" URL. A Google Sheet or a Slack channel goes through Zapier or Make the same
  way.
- **A custom-code handler**: a CRM or mailing list that needs a login or its own field mapping (HubSpot's
  API, Mailchimp, MailerLite, Pipedrive, Salesforce…), or anything a webhook can't express.

### 1. The destination gives you a URL to send leads to → a webhook (no code)

Every submission is posted to the URL with all of its answers under readable names: each field's
`inputName` (`name`, `email`, `message`, …), then any extra inputs the page posted, then a `submission`
block with the entry `id`, the `form`, `submitted_at` and the `page_url`. The webhook's page in the site
console shows a preview of the exact body. The easiest path is for the owner to add it in the site
console: **Forms → the form → Settings → Webhooks → Add new**, then paste the URL. Or you add the feed to
the definition:

```json
"feeds": [
  { "id": 1, "addon_slug": "webhook", "is_active": true, "feed_order": 0,
    "meta": { "feedName": "Send to GoHighLevel", "requestMethod": "POST", "requestFormat": "json",
              "requestBodyType": "all_fields" },
    "blink": { "requestURLSecret": "FEED_GHL_LEADS" } }
]
```

`addon_slug` is the integration's type: copy it exactly as shown. Prefer `requestURLSecret` (a URL kept
as a secret, named `FEED_…`) over pasting the URL into the file as `meta.requestURL`, because a
lead-intake URL in a public repository lets anyone post fake leads. A receiver that wants a key in a
header gets it the same way: `"blink": { "headerSecrets": { "Authorization": "FEED_GHL_LEADS_AUTH" } }`.
Secrets are set by the **BlinkPages team**: ask them to store each value under that exact name. Never put
the URL, or any key, in a commit, an issue or a pull request.

### 2. The CRM needs code (a login, a field mapping) → a custom-code handler

The **snippet that runs on every BlinkForm submission** is a function your site exports from
`src/blink-routes.js` as `formHandlers.<name>`. A `code` feed on the form names it. It runs on the
server after the submission is recorded, so a key it uses never reaches the visitor's browser. It gets
the answers as `submission.data` under readable keys (`{ name, email, phone, message, … }`, plus any
extra inputs the page posted), and `submission.replyTo`, `submission.form` and `submission.entry`
(`id`, `createdAt`, `page`, and `replay: true` when the owner re-sent it from the console).

```js
// src/blink-routes.js
export const formHandlers = {
  // Submits each lead to the owner's existing HubSpot form, so HubSpot's own
  // notifications, lists and workflows for that form keep working.
  hubspot: async (submission, env) => {
    const d = submission.data;
    const [firstname, ...rest] = String(d.name || "").trim().split(/\s+/);
    const res = await fetch(
      // portalId and formGuid are the two ids in the owner's HubSpot embed code.
      "https://api.hsforms.com/submissions/v3/integration/submit/PORTAL_ID/FORM_GUID",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          fields: [
            { objectTypeId: "0-1", name: "email", value: d.email },
            { objectTypeId: "0-1", name: "firstname", value: firstname || "" },
            { objectTypeId: "0-1", name: "lastname", value: rest.join(" ") },
            { objectTypeId: "0-1", name: "phone", value: d.phone || "" },
            { objectTypeId: "0-1", name: "message", value: d.message || "" },
          ],
          context: { hutk: d.hutk || undefined, pageUri: submission.entry.page || undefined },
        }),
      },
    );
    if (!res.ok) return { ok: false, error: `HubSpot answered ${res.status}` };
  },
};
```

```json
"feeds": [
  { "id": 2, "addon_slug": "code", "is_active": true, "feed_order": 0,
    "meta": { "feedName": "Send to HubSpot", "handler": "hubspot" } }
]
```

For the HubSpot visit history (`hutk` above), add `<input type="hidden" name="hutk" />` to the form, and
in the form's script fill it from the `hubspotutk` cookie before sending.

**Credentials.** A CRM that needs a key (HubSpot's contacts API, Pipedrive, Salesforce, a GoHighLevel
API key, …) reads it from `env` in the handler, never from the code:
- **If the CRM is one of the owner's BlinkMetrics connections, use a Gatekeeper key**: send the CRM's own
  request to `https://gatekeeper.blinkmetrics.com` with `env["<secret_name>"]` as the bearer token
  (see *Gatekeeper* in [`blinkpages.md`](blinkpages.md)). The CRM's real credential then never leaves
  BlinkMetrics, and the owner can see and revoke every call the site makes.
- Otherwise use the CRM's own token, stored by the BlinkPages team as a secret on the site
  (`HUBSPOT_TOKEN`, say).

**Before it can run, the BlinkPages team switches site code on for this site** (and stores any secret
the handler reads). Write the handler and the feed in the draft, then ask the team for both in one
message, naming each secret exactly. Until then the console shows the integration as *Won't run*, with
the reason. Leads are still recorded and emailed in the meantime.

**Rules for a handler:**
- Return `{ ok: false, error: "…" }` (or throw) when the CRM refuses. The message is shown to the owner,
  so never put a key or the CRM's raw response in it.
- A success may say something: `{ ok: true, note: "…" }` shows the note on the entry's Delivery card
  (same rule: no keys, no raw responses).
- Work within 10 seconds (25 when the submission has a file). There are no automatic retries, so create
  the record in one call where you can.
- It runs on a draft too, for real: a submission on the draft's preview calls the CRM. `submission.entry.env` is
  `"preview"` there and `"production"` on the live site, for a handler that should act differently.

## Testing a form and its integrations

**On the draft: it sends for real.** A submission made on the draft's preview emails the form's real
recipients, posts to its real webhooks and runs its custom code, with the draft's own settings. The page
says so when somebody starts filling the form in. So before you submit one:
- **Ask the owner first**, naming who will be emailed and which tools will get the answers.
- Use obviously made-up details, and one submission rather than several.
- To check only the markup or the page, don't submit.

The entry is under **Forms → the form → Entries** with *Include test submissions from previews* ticked.
Its **Delivery** card says what happened to each email, webhook and custom-code run. Check too that each
answer landed under its field: one listed under "Other fields the page sent" means the input's `name`
doesn't match the field's `inputName`. Uploaded files aren't kept on a draft, so test those on the live
site. If every row says the test was only recorded, this site's editor is from before drafts sent
(December 2026) and the first real test is after publishing. Never count on that: treat every draft as one
that sends.

**After publishing.** Where the draft wasn't tested, make one submission with obviously made-up details, then
open that entry in the console. Its **Delivery** card lists every email, webhook and custom-code run with what happened:
sent, failed (with the reason), not set up yet (*Won't run*, with the reason), or skipped because its
condition didn't match.

**Sending one delivery again.** Each row on an entry's Delivery card has a button that re-sends that one
delivery (one email, one webhook, or one custom-code run) using the form's current settings and the
site's current code, once a minute at most: **Try again** after a failure or a delivery that wasn't set
up yet, **Send again** (custom code: **Run again**) after one that went. So after fixing a handler or a
webhook URL, publish the fix and press Try again on the failed row instead of asking someone to submit
again. The receiver can tell a repeat: a webhook carries the header `X-Blink-Replay: 1`, and a handler
sees `submission.entry.replay === true`, so it can skip creating a duplicate. A test from a draft has no such
button: submit the form on the draft again.

**A dry run of a handler.** On a first test, a handler can skip the real call and return
`{ ok: true, note: "would create a contact for <name>" }`. The note shows on the Delivery card, so the
owner can check the mapping before anything reaches their CRM. Remove the dry run in the next draft.

**What a webhook receiver can rely on.** Every webhook carries `User-Agent: BlinkPages-Forms/1`,
`X-Blink-Form: <slug>` and `X-Blink-Entry: <entry id>` (use the entry id to ignore a duplicate). One from a
draft also carries `X-Blink-Test: 1`. It is
sent once, with a 5-second timeout; any 2xx answer counts as delivered. When the BlinkPages team has set
the site's `FORMS_WEBHOOK_SECRET`, it is also signed: `X-Blink-Timestamp: <unix seconds>` and
`X-Blink-Signature: t=<ts>,v1=<hex>`, where `<hex>` is the HMAC-SHA256 of `"<ts>.<raw body>"` with that
secret. A receiver the owner runs themselves can check it:

```js
// In the receiver (Node 18+ or a Worker). `raw` is the request body exactly as received.
async function isFromBlinkForms(raw, signatureHeader, secret) {
  const { t, v1 } = Object.fromEntries(signatureHeader.split(",").map((p) => p.split("=")));
  if (!t || !v1 || Math.abs(Date.now() / 1000 - Number(t)) > 300) return false;   // refuse stale requests
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = await crypto.subtle.sign("HMAC", key, enc.encode(`${t}.${raw}`));
  const hex = [...new Uint8Array(mac)].map((b) => b.toString(16).padStart(2, "0")).join("");
  return hex === v1;
}
```

## When the owner asks about their submissions

- **"Where do my submissions go?"** Every one is kept in the site console for 90 days (**Forms → the
  form → Entries**), emailed as the form's notifications say, and sent to each integration it has. Read
  the form's definition and tell them exactly who gets each email and where each integration sends.
- **"Can I get them all in a spreadsheet?"** Yes, where the form's **Entries** page has **Export CSV**: up to
  5,000 of the newest, spam included and marked. It's rolling out, so a site without the button yet gets it
  with an editor update. The file holds visitors' personal details: never commit it to the site's repo.
- **"I'm not getting the emails."** Open a recent entry's Delivery card. *Not configured* means form
  email isn't switched on for the site yet: ask the BlinkPages team. *Sent* means it left: check the
  address in `to` (or `config/email.yml`) and the spam folder. *Not sent — its condition didn't match*
  means the email's condition excluded that submission.
- **"Why does it say 'Not on a page'?"** No `<form>` tag on the published site names the form. If it is on a
  page, its tag is missing `data-blink-form="<slug>"`: add it
  ([Every `<form>` tag names its form](#every-form-tag-names-its-form)). Submissions were never affected. If it
  really is on no page, the settings file is a leftover. It still accepts posts, so ask the owner whether to
  delete it. A checkout or a button that posts from a script, with no `<form>` of its own, reads this way too,
  and that is fine.
- **"The form isn't working."** Read the form's warnings in the console: each names a part of the file
  that was dropped (an invalid address, a condition naming a missing field, an integration turned off).
  Fix the file in a draft. Never work around it with a hand-written route.
