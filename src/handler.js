// Core logic: validate a form submission, filter spam, optionally check
// Cloudflare Turnstile, and send the result as an email via the Brevo API.

const DEFAULTS = {
  path: '/api/contact',
  configPath: '/api/config',
  honeypotField: 'website',
  timestampField: 't',
  minFillMs: 3000,
  allowCrossOrigin: false,
  subject: 'New form submission',
  senderName: 'Website form',
  replyToField: 'email',
  replyToNameField: 'name',
  messages: {
    methodNotAllowed: 'Method not allowed.',
    badOrigin: 'Invalid origin.',
    badRequest: 'Invalid request.',
    invalid: 'Please check the highlighted fields.',
    required: 'This field is required.',
    tooShort: 'This value is too short.',
    email: 'Please enter a valid email address.',
    option: 'Invalid choice.',
    captchaMissing: 'Please complete the security check.',
    captchaFailed: 'The security check failed. Please try again.',
    notConfigured: 'The form is not set up yet.',
    sendFailed: 'Your message could not be sent. Please try again later.',
  },
};

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const BREVO_URL = 'https://api.brevo.com/v3/smtp/email';
const TURNSTILE_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

/**
 * Create a Worker `fetch` handler for one form.
 * @param {object} userConfig see README for all options
 */
export function createFormHandler(userConfig = {}) {
  const config = {
    ...DEFAULTS,
    ...userConfig,
    messages: {...DEFAULTS.messages, ...(userConfig.messages || {})},
  };
  if (!Array.isArray(config.fields) || config.fields.length === 0) {
    throw new Error('createFormHandler: config.fields must be a non-empty array');
  }

  return async function fetch(request, env = {}) {
    const url = new URL(request.url);
    if (url.pathname === config.configPath) {
      return json({turnstileSiteKey: turnstileEnabled(env) ? env.TURNSTILE_SITE_KEY : null}, 200, {
        'cache-control': 'public, max-age=300',
      });
    }
    if (url.pathname === config.path) {
      if (request.method !== 'POST') {
        return json({ok: false, error: config.messages.methodNotAllowed}, 405, {Allow: 'POST'});
      }
      return handleSubmission(request, env, config);
    }
    if (env.ASSETS) return env.ASSETS.fetch(request);
    return new Response('Not found', {status: 404});
  };
}

async function handleSubmission(request, env, config) {
  const msg = config.messages;

  if (!config.allowCrossOrigin) {
    const origin = request.headers.get('Origin');
    if (origin && hostOf(origin) !== new URL(request.url).host) {
      return json({ok: false, error: msg.badOrigin}, 403);
    }
  }

  let form;
  try {
    form = await request.formData();
  } catch {
    return json({ok: false, error: msg.badRequest}, 400);
  }

  // Spam filter: the hidden honeypot field must stay empty and filling the
  // form must take at least `minFillMs`. Bots get a fake success response.
  if (isSpam(form, config)) return json({ok: true});

  const {data, errors} = validate(form, config);
  if (Object.keys(errors).length) {
    return json({ok: false, error: msg.invalid, fields: errors}, 422);
  }

  if (turnstileEnabled(env)) {
    const token = String(form.get('cf-turnstile-response') || '');
    if (!token) return json({ok: false, error: msg.captchaMissing, captcha: true}, 422);
    if (!(await verifyTurnstile(token, request, env))) {
      return json({ok: false, error: msg.captchaFailed, captcha: true}, 403);
    }
  }

  if (!env.BREVO_API_KEY || !env.MAIL_TO || !env.MAIL_FROM) {
    return json({ok: false, error: msg.notConfigured}, 503);
  }

  const res = await globalThis.fetch(env.MAIL_API_URL || BREVO_URL, {
    method: 'POST',
    headers: {'api-key': env.BREVO_API_KEY, 'content-type': 'application/json', accept: 'application/json'},
    body: JSON.stringify(buildEmail(data, config, env)),
  });
  if (!res.ok) {
    console.error('Brevo error', res.status, await res.text());
    return json({ok: false, error: msg.sendFailed}, 502);
  }
  return json({ok: true});
}

export function isSpam(form, config) {
  const honeypot = String(form.get(config.honeypotField) ?? '').trim();
  if (honeypot) return true;
  if (!config.minFillMs) return false;
  const startedAt = Number(form.get(config.timestampField) || 0);
  return !startedAt || Date.now() - startedAt < config.minFillMs;
}

export function validate(form, config) {
  const msg = config.messages;
  const data = {};
  const errors = {};
  for (const field of config.fields) {
    const max = field.maxLength ?? 200;
    const value = String(form.get(field.name) ?? '').trim().slice(0, max);
    data[field.name] = value;

    if (!value) {
      if (field.required) errors[field.name] = field.message || msg.required;
      continue;
    }
    if (field.minLength && value.length < field.minLength) {
      errors[field.name] = field.message || msg.tooShort;
    } else if (field.type === 'email' && !EMAIL_RE.test(value)) {
      errors[field.name] = field.message || msg.email;
    } else if (field.options && !field.options.includes(value)) {
      errors[field.name] = field.message || msg.option;
    } else if (field.type === 'checkbox' && field.value !== undefined && value !== field.value) {
      errors[field.name] = field.message || msg.option;
    }
  }
  return {data, errors};
}

export function buildEmail(data, config, env) {
  const rows = config.fields
    .filter((f) => !f.hidden && !f.multiline && data[f.name])
    .map((f) => [f.label || f.name, data[f.name]]);
  const blocks = config.fields
    .filter((f) => !f.hidden && f.multiline && data[f.name])
    .map((f) => [f.label || f.name, data[f.name]]);

  const text = [
    rows.map(([k, v]) => `${k}: ${v}`).join('\n'),
    ...blocks.map(([k, v]) => `${k}:\n${v}`),
  ].join('\n\n');

  const html =
    `<table style="font-family:Arial,sans-serif;font-size:14px;border-collapse:collapse">` +
    rows
      .map(([k, v]) => `<tr><td style="padding:4px 16px 4px 0;color:#666;vertical-align:top">${esc(k)}</td><td style="padding:4px 0">${esc(v)}</td></tr>`)
      .join('') +
    `</table>` +
    blocks
      .map(([k, v]) => `<p style="font-family:Arial,sans-serif;font-size:14px;white-space:pre-wrap"><strong>${esc(k)}</strong><br>${esc(v)}</p>`)
      .join('');

  const subject = typeof config.subject === 'function' ? config.subject(data) : config.subject;
  const email = {
    sender: {name: config.senderName, email: env.MAIL_FROM},
    to: [{email: env.MAIL_TO}],
    subject: String(subject).replace(/[\r\n]+/g, ' ').slice(0, 180),
    textContent: text,
    htmlContent: html,
  };
  const replyTo = data[config.replyToField];
  if (replyTo && EMAIL_RE.test(replyTo)) {
    email.replyTo = {email: replyTo};
    const name = data[config.replyToNameField];
    if (name) email.replyTo.name = name;
  }
  return email;
}

function turnstileEnabled(env) {
  return Boolean(env.TURNSTILE_SECRET_KEY && env.TURNSTILE_SITE_KEY);
}

async function verifyTurnstile(token, request, env) {
  const body = new FormData();
  body.append('secret', env.TURNSTILE_SECRET_KEY);
  body.append('response', token.slice(0, 2048));
  const ip = request.headers.get('CF-Connecting-IP');
  if (ip) body.append('remoteip', ip);
  try {
    const res = await globalThis.fetch(env.TURNSTILE_VERIFY_URL || TURNSTILE_URL, {method: 'POST', body});
    const out = await res.json();
    return out.success === true;
  } catch (err) {
    console.error('Turnstile unreachable', err);
    return false;
  }
}

function hostOf(origin) {
  try {
    return new URL(origin).host;
  } catch {
    return null;
  }
}

export function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
}

function json(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers},
  });
}
