# cloudflare-form-worker

A small [Cloudflare Worker](https://developers.cloudflare.com/workers/) that receives HTML form
submissions, validates them, filters spam and sends them to you as an email via the
[Brevo](https://www.brevo.com/) transactional email API.

No dependencies. No database. One file of logic (`src/handler.js`).

## Features

- **Field validation** from a simple config: required, min/max length, email format, allowed options, checkbox value
- **Spam filter** without a captcha: hidden honeypot field plus a minimum fill time
- **Optional [Cloudflare Turnstile](https://developers.cloudflare.com/turnstile/)** check, switched on by setting two keys
- **Same-origin check** on the `Origin` header
- **Safe email output**: all values are HTML-escaped, newlines are stripped from the subject
- **Reply-To** set to the sender, so you can answer with one click
- **JSON responses** with per-field error messages, easy to show next to the inputs
- Serves your static site too (via the `ASSETS` binding), so one Worker can host a whole small website

## Quick start

```sh
git clone https://github.com/H4waiian/cloudflare-form-worker.git
cd cloudflare-form-worker
cp .dev.vars.example .dev.vars   # add your Brevo API key
npx wrangler dev                 # open http://localhost:8787
```

Edit `MAIL_TO` and `MAIL_FROM` in `wrangler.toml`. `MAIL_FROM` must be a sender address verified in Brevo.

Deploy:

```sh
npx wrangler secret put BREVO_API_KEY
npx wrangler deploy
```

## Configure your form

Fields are defined in `src/index.js`:

```js
import {createFormHandler} from './handler.js';

export default {
  fetch: createFormHandler({
    path: '/api/contact',
    subject: (data) => `Contact form: ${data.name}`,
    fields: [
      {name: 'name', label: 'Name', required: true, minLength: 2, maxLength: 120},
      {name: 'email', label: 'Email', type: 'email', required: true},
      {name: 'topic', label: 'Topic', options: ['General', 'Support', 'Sales']},
      {name: 'message', label: 'Message', required: true, multiline: true, maxLength: 3000},
      {name: 'consent', type: 'checkbox', value: 'yes', required: true, hidden: true},
    ],
  }),
};
```

### Field options

| Option | Meaning |
|---|---|
| `name` | Form field name (required) |
| `label` | Name shown in the email (default: `name`) |
| `required` | Field must not be empty |
| `minLength` / `maxLength` | Length limits; longer input is cut to `maxLength` (default 200) |
| `type: 'email'` | Must look like an email address |
| `options` | Value must be one of these strings |
| `type: 'checkbox'`, `value` | Checkbox must send exactly this value |
| `multiline` | Shown as its own paragraph in the email |
| `hidden` | Validated, but not included in the email |
| `message` | Custom error message for this field |

### Handler options

| Option | Default |
|---|---|
| `path` | `/api/contact` |
| `configPath` | `/api/config` (returns the public Turnstile site key) |
| `honeypotField` | `website` |
| `timestampField` | `t` (set to `Date.now()` when the page loads) |
| `minFillMs` | `3000`; `0` disables the time check |
| `allowCrossOrigin` | `false` |
| `subject` | string or `(data) => string` |
| `senderName` | `Website form` |
| `replyToField` / `replyToNameField` | `email` / `name` |
| `messages` | override any error text, e.g. to translate them |

## Environment

| Name | Kind | Purpose |
|---|---|---|
| `BREVO_API_KEY` | secret | Brevo API key |
| `MAIL_TO` | variable | Where submissions are sent |
| `MAIL_FROM` | variable | Verified sender address in Brevo |
| `TURNSTILE_SITE_KEY` | variable | Optional, public Turnstile key |
| `TURNSTILE_SECRET_KEY` | secret | Optional, Turnstile secret |

Turnstile is only used when **both** Turnstile keys are set.

## Responses

| Status | Body | When |
|---|---|---|
| 200 | `{"ok": true}` | Sent (also returned to detected bots, so they learn nothing) |
| 422 | `{"ok": false, "error": "...", "fields": {"email": "..."}}` | Validation failed |
| 403 | `{"ok": false, ...}` | Foreign origin or failed Turnstile |
| 503 | `{"ok": false, ...}` | Mail settings missing |
| 502 | `{"ok": false, ...}` | Brevo returned an error |

A complete example form with client-side handling is in [`example/index.html`](example/index.html).

## Tests

```sh
npm test
```

Uses the built-in Node.js test runner (Node 20+), no install needed.

## Origin

This started as the contact form of a small company website and was extracted into a
reusable project. Issues and pull requests are welcome.

## License

[MIT](LICENSE) © H4waiian
