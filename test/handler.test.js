import {test, beforeEach, afterEach} from 'node:test';
import assert from 'node:assert/strict';
import {createFormHandler, validate, isSpam, buildEmail, esc} from '../src/handler.js';

const FIELDS = [
  {name: 'name', label: 'Name', required: true, minLength: 2},
  {name: 'email', label: 'Email', type: 'email', required: true},
  {name: 'topic', label: 'Topic', options: ['General', 'Support']},
  {name: 'message', label: 'Message', multiline: true, maxLength: 20},
  {name: 'consent', type: 'checkbox', value: 'yes', required: true, hidden: true},
];
const ENV = {BREVO_API_KEY: 'test-key', MAIL_TO: 'inbox@example.com', MAIL_FROM: 'form@example.com'};
const URL_ = 'https://example.com/api/contact';

function validForm(overrides = {}) {
  const fd = new FormData();
  const values = {
    name: 'Ada Lovelace',
    email: 'ada@example.com',
    topic: 'General',
    message: 'Hello',
    consent: 'yes',
    website: '',
    t: String(Date.now() - 10_000),
    ...overrides,
  };
  for (const [k, v] of Object.entries(values)) if (v !== undefined) fd.append(k, v);
  return fd;
}

function post(form, headers = {}) {
  return new Request(URL_, {method: 'POST', body: form, headers});
}

let calls;
let realFetch;
let realError;
beforeEach(() => {
  calls = [];
  realFetch = globalThis.fetch;
  realError = console.error;
  console.error = () => {};
  globalThis.fetch = async (url, init) => {
    calls.push({url: String(url), init});
    return new Response('{}', {status: 201});
  };
});
afterEach(() => {
  globalThis.fetch = realFetch;
  console.error = realError;
});

const handler = createFormHandler({fields: FIELDS, subject: (d) => `From ${d.name}`});

test('throws without fields', () => {
  assert.throws(() => createFormHandler({}), /fields/);
});

test('rejects GET on the form path', async () => {
  const res = await handler(new Request(URL_), ENV);
  assert.equal(res.status, 405);
  assert.equal(res.headers.get('Allow'), 'POST');
});

test('returns 404 for unknown paths without ASSETS', async () => {
  const res = await handler(new Request('https://example.com/nope'), ENV);
  assert.equal(res.status, 404);
});

test('falls back to ASSETS for other paths', async () => {
  const env = {...ENV, ASSETS: {fetch: async () => new Response('static')}};
  const res = await handler(new Request('https://example.com/index.html'), env);
  assert.equal(await res.text(), 'static');
});

test('sends a valid submission to Brevo', async () => {
  const res = await handler(post(validForm()), ENV);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), {ok: true});
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://api.brevo.com/v3/smtp/email');
  assert.equal(calls[0].init.headers['api-key'], 'test-key');
  const body = JSON.parse(calls[0].init.body);
  assert.equal(body.subject, 'From Ada Lovelace');
  assert.deepEqual(body.to, [{email: 'inbox@example.com'}]);
  assert.deepEqual(body.replyTo, {email: 'ada@example.com', name: 'Ada Lovelace'});
  assert.match(body.textContent, /Name: Ada Lovelace/);
  assert.doesNotMatch(body.textContent, /consent/i);
});

test('rejects a foreign Origin header', async () => {
  const res = await handler(post(validForm(), {Origin: 'https://evil.example'}), ENV);
  assert.equal(res.status, 403);
  assert.equal(calls.length, 0);
});

test('accepts a same-host Origin header', async () => {
  const res = await handler(post(validForm(), {Origin: 'https://example.com'}), ENV);
  assert.equal(res.status, 200);
});

test('silently drops honeypot submissions', async () => {
  const res = await handler(post(validForm({website: 'http://spam'})), ENV);
  assert.deepEqual(await res.json(), {ok: true});
  assert.equal(calls.length, 0);
});

test('silently drops submissions that are too fast or lack a timestamp', async () => {
  for (const t of [String(Date.now()), undefined]) {
    const res = await handler(post(validForm({t})), ENV);
    assert.deepEqual(await res.json(), {ok: true});
  }
  assert.equal(calls.length, 0);
});

test('returns field errors with 422', async () => {
  const form = validForm({name: 'A', email: 'nope', topic: 'Other', consent: 'no'});
  const res = await handler(post(form), ENV);
  assert.equal(res.status, 422);
  const out = await res.json();
  assert.deepEqual(Object.keys(out.fields).sort(), ['consent', 'email', 'name', 'topic']);
  assert.equal(calls.length, 0);
});

test('returns 503 when mail settings are missing', async () => {
  const res = await handler(post(validForm()), {BREVO_API_KEY: 'k'});
  assert.equal(res.status, 503);
  assert.equal(calls.length, 0);
});

test('returns 502 when Brevo fails', async () => {
  globalThis.fetch = async () => new Response('down', {status: 500});
  const res = await handler(post(validForm()), ENV);
  assert.equal(res.status, 502);
});

test('Turnstile: missing token is rejected', async () => {
  const env = {...ENV, TURNSTILE_SITE_KEY: 'site', TURNSTILE_SECRET_KEY: 'secret'};
  const res = await handler(post(validForm()), env);
  assert.equal(res.status, 422);
  assert.equal((await res.json()).captcha, true);
});

test('Turnstile: failed verification is rejected', async () => {
  globalThis.fetch = async () => Response.json({success: false});
  const env = {...ENV, TURNSTILE_SITE_KEY: 'site', TURNSTILE_SECRET_KEY: 'secret'};
  const res = await handler(post(validForm({'cf-turnstile-response': 'tok'})), env);
  assert.equal(res.status, 403);
});

test('Turnstile: successful verification sends the email', async () => {
  globalThis.fetch = async (url, init) => {
    calls.push({url: String(url), init});
    return String(url).includes('turnstile') ? Response.json({success: true}) : new Response('{}', {status: 201});
  };
  const env = {...ENV, TURNSTILE_SITE_KEY: 'site', TURNSTILE_SECRET_KEY: 'secret'};
  const res = await handler(post(validForm({'cf-turnstile-response': 'tok'})), env);
  assert.equal(res.status, 200);
  assert.equal(calls.length, 2);
});

test('config endpoint exposes the site key only when Turnstile is complete', async () => {
  const req = () => new Request('https://example.com/api/config');
  assert.deepEqual(await (await handler(req(), ENV)).json(), {turnstileSiteKey: null});
  const half = {...ENV, TURNSTILE_SITE_KEY: 'site'};
  assert.deepEqual(await (await handler(req(), half)).json(), {turnstileSiteKey: null});
  const full = {...half, TURNSTILE_SECRET_KEY: 'secret'};
  assert.deepEqual(await (await handler(req(), full)).json(), {turnstileSiteKey: 'site'});
});

test('validate trims and truncates to maxLength', () => {
  const config = {fields: FIELDS, messages: {}};
  const {data} = validate(validForm({message: '  ' + 'x'.repeat(50) + '  '}), config);
  assert.equal(data.message.length, 20);
});

test('optional empty fields pass validation', () => {
  const config = {fields: FIELDS, messages: {}};
  const {errors} = validate(validForm({topic: '', message: ''}), config);
  assert.deepEqual(errors, {});
});

test('isSpam can disable the time check', () => {
  const config = {honeypotField: 'website', timestampField: 't', minFillMs: 0};
  assert.equal(isSpam(validForm({t: undefined}), config), false);
});

test('buildEmail escapes HTML and strips newlines from the subject', () => {
  const config = {fields: FIELDS, subject: 'Hi\r\nBcc: x', senderName: 'Form', replyToField: 'email', replyToNameField: 'name'};
  const mail = buildEmail({name: '<b>x</b>', email: 'a@b.cd', message: '<script>'}, config, ENV);
  assert.equal(mail.subject, 'Hi Bcc: x');
  assert.doesNotMatch(mail.htmlContent, /<script>|<b>x/);
  assert.match(mail.htmlContent, /&lt;script&gt;/);
});

test('esc escapes all special characters', () => {
  assert.equal(esc(`<a href="x">'&'</a>`), '&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;');
});
