import test from "node:test";
import assert from "node:assert/strict";

import worker, {
  ALLOWED_ORIGIN,
  MAX_CONFIRMATIONS_PER_DAY,
  isValidToken,
  newToken,
} from "../src/worker.js";

const NOTIFY_OK =
  "Check your inbox: we've sent you a link to confirm your address.";
const SEND_FAILED =
  "We couldn't send the confirmation email. Please try again later.";
const FULL = "The list is full for now.";
const TOO_MANY_SIGNUPS = "Too many sign-ups today. Please try again tomorrow.";
const TOO_MANY_TRIES = "Too many tries. Please wait a minute and try again.";
const GENERIC_ERROR = "Something went wrong. Please try again later.";
const ONE_CLICK = "List-Unsubscribe=One-Click";

const CSP =
  "default-src 'none'; style-src 'unsafe-inline'; img-src data:; form-action 'self'; base-uri 'none'; frame-ancestors 'none'";

function dayOffset(days) {
  return new Date(Date.now() - days * 24 * 60 * 60 * 1000)
    .toISOString()
    .slice(0, 10);
}

function isoHoursAgo(hours) {
  return new Date(Date.now() - hours * 60 * 60 * 1000).toISOString();
}

// An in-memory stand-in for D1 that understands the statements the Worker
// issues. Email keys are lower-cased, like the NOCASE column.
function makeDb(initialRows = []) {
  const rows = new Map();
  for (const row of initialRows) {
    rows.set(row.email.toLowerCase(), {
      email: row.email,
      added_at: row.added_at,
      confirmed_at: row.confirmed_at ?? null,
      token: row.token ?? null,
      last_sent_at: row.last_sent_at ?? null,
    });
  }

  function findByToken(token) {
    for (const row of rows.values()) {
      if (row.token === token) return row;
    }
    return null;
  }

  return {
    rows,
    prepared: 0,
    state: { insertConflict: false },
    prepare(sql) {
      this.prepared += 1;
      const db = this;
      const statement = {
        sql,
        params: [],
        bind(...args) {
          this.params = args;
          return this;
        },
        async run() {
          if (sql.startsWith("INSERT INTO subscribers")) {
            const [email, addedAt, token, lastSentAt] = this.params;
            if (db.state.insertConflict) {
              // Simulate a competing sign-up that won the race.
              rows.set(email.toLowerCase(), {
                email,
                added_at: addedAt,
                confirmed_at: null,
                token,
                last_sent_at: lastSentAt,
              });
              throw new Error("UNIQUE constraint failed: subscribers.email");
            }
            rows.set(email.toLowerCase(), {
              email,
              added_at: addedAt,
              confirmed_at: null,
              token,
              last_sent_at: lastSentAt,
            });
            return { success: true, meta: { changes: 1 } };
          }
          if (sql.startsWith("DELETE FROM subscribers WHERE confirmed_at IS NULL")) {
            const [cutoff] = this.params;
            let changes = 0;
            for (const [key, row] of rows) {
              if (row.confirmed_at == null && row.added_at < cutoff) {
                rows.delete(key);
                changes += 1;
              }
            }
            return { success: true, meta: { changes } };
          }
          if (sql.startsWith("DELETE FROM subscribers WHERE token =")) {
            const [token] = this.params;
            const row = findByToken(token);
            if (row) rows.delete(row.email.toLowerCase());
            return { success: true, meta: { changes: row ? 1 : 0 } };
          }
          if (sql.startsWith("DELETE FROM subscribers WHERE email =")) {
            const [email] = this.params;
            const deleted = rows.delete(String(email).toLowerCase());
            return { success: true, meta: { changes: deleted ? 1 : 0 } };
          }
          if (sql.startsWith("UPDATE subscribers SET last_sent_at")) {
            const [lastSentAt, email] = this.params;
            const row = rows.get(String(email).toLowerCase());
            if (row) row.last_sent_at = lastSentAt;
            return { success: true, meta: { changes: row ? 1 : 0 } };
          }
          if (sql.startsWith("UPDATE subscribers SET confirmed_at")) {
            const [confirmedAt, token] = this.params;
            const row = findByToken(token);
            if (row) row.confirmed_at = confirmedAt;
            return { success: true, meta: { changes: row ? 1 : 0 } };
          }
          throw new Error(`Unsupported run statement: ${sql}`);
        },
        async first() {
          if (
            sql.startsWith(
              "SELECT COUNT(*) AS n FROM subscribers WHERE confirmed_at IS NULL AND last_sent_at >="
            )
          ) {
            const [cutoff] = this.params;
            let n = 0;
            for (const row of rows.values()) {
              if (
                row.confirmed_at == null &&
                row.last_sent_at != null &&
                row.last_sent_at >= cutoff
              ) {
                n += 1;
              }
            }
            return { n };
          }
          if (sql.startsWith("SELECT COUNT(*)")) {
            return { n: rows.size };
          }
          if (
            sql.startsWith(
              "SELECT email, added_at, confirmed_at, token, last_sent_at FROM subscribers WHERE email ="
            )
          ) {
            const [email] = this.params;
            return rows.get(String(email).toLowerCase()) ?? null;
          }
          if (sql.startsWith("SELECT email FROM subscribers WHERE token =")) {
            const [token] = this.params;
            const row = findByToken(token);
            return row ? { email: row.email } : null;
          }
          if (sql.startsWith("SELECT confirmed_at FROM subscribers WHERE token =")) {
            const [token] = this.params;
            const row = findByToken(token);
            return row ? { confirmed_at: row.confirmed_at } : null;
          }
          throw new Error(`Unsupported first statement: ${sql}`);
        },
        async all() {
          throw new Error(`Unsupported all statement: ${sql}`);
        },
      };
      return statement;
    },
  };
}

function makeEmail() {
  const calls = [];
  const state = { throwOnSend: false };
  return {
    calls,
    state,
    async send(message) {
      calls.push(message);
      if (state.throwOnSend) throw new Error("send failed");
      return { messageId: `message-${calls.length}` };
    },
  };
}

function makeEnv(initialRows = []) {
  return {
    DB: makeDb(initialRows),
    EMAIL: makeEmail(),
    ASSETS: {
      fetch: async () =>
        new Response("asset", { status: 200, headers: { "Content-Type": "text/html" } }),
    },
  };
}

function makeRequest(
  path,
  {
    method = "POST",
    origin = ALLOWED_ORIGIN,
    contentType = "application/json",
    body = JSON.stringify({ email: "person@example.com" }),
    headers = {},
  } = {}
) {
  const h = new Headers(headers);
  if (origin !== null) h.set("Origin", origin);
  if (contentType !== null) h.set("Content-Type", contentType);

  const init = { method, headers: h };
  if (method !== "GET" && method !== "HEAD") init.body = body;

  return new Request(`https://nuhk.dev${path}`, init);
}

async function call(env, path, options) {
  return worker.fetch(makeRequest(path, options), env);
}

function form(token) {
  return {
    contentType: "application/x-www-form-urlencoded",
    body: `t=${encodeURIComponent(token)}`,
  };
}

function seedRow(overrides = {}) {
  return {
    email: "person@example.com",
    added_at: dayOffset(1),
    confirmed_at: null,
    token: "A".repeat(43),
    last_sent_at: isoHoursAgo(0),
    ...overrides,
  };
}

function tokenFromEmail(message) {
  const match = /confirm\?t=([A-Za-z0-9_-]{43})/.exec(message.text);
  return match ? match[1] : null;
}

async function assertJson(response, status, body) {
  assert.equal(response.status, status);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.get("content-type"), "application/json; charset=utf-8");
  assert.deepEqual(await response.json(), body);
}

async function assertHtmlPage(response, status, includes) {
  assert.equal(response.status, status);
  assert.equal(response.headers.get("content-type"), "text/html; charset=utf-8");
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.get("referrer-policy"), "no-referrer");
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  assert.equal(response.headers.get("content-security-policy"), CSP);
  const html = await response.text();
  for (const text of includes) {
    assert.ok(html.includes(text), `page should include ${JSON.stringify(text)}`);
  }
  return html;
}

// ---------------------------------------------------------------------------
// Notify: existing behaviour.

test("notify stores an address and answers 200", async () => {
  const env = makeEnv();

  const response = await call(env, "/api/notify", {
    body: JSON.stringify({ email: "Person@Example.com" }),
  });

  await assertJson(response, 200, { ok: true, message: NOTIFY_OK });
  assert.equal(env.DB.rows.size, 1);

  const row = env.DB.rows.get("person@example.com");
  assert.equal(row.email, "Person@Example.com");
  assert.match(row.added_at, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(row.added_at, new Date().toISOString().slice(0, 10));
  assert.equal(row.confirmed_at, null);
  assert.match(row.token, /^[A-Za-z0-9_-]{43}$/);
  assert.match(row.last_sent_at, /^\d{4}-\d{2}-\d{2}T/);
});

test("the same address in different case is stored once", async () => {
  const env = makeEnv();

  const first = await call(env, "/api/notify", {
    body: JSON.stringify({ email: "A@X.com" }),
  });
  const second = await call(env, "/api/notify", {
    body: JSON.stringify({ email: "a@x.com" }),
  });

  await assertJson(first, 200, { ok: true, message: NOTIFY_OK });
  await assertJson(second, 200, { ok: true, message: NOTIFY_OK });
  assert.equal(env.DB.rows.size, 1);
  assert.equal(env.EMAIL.calls.length, 1);
});

test("notify trims spaces around the address", async () => {
  const env = makeEnv();

  const response = await call(env, "/api/notify", {
    body: JSON.stringify({ email: "  person@example.com  " }),
  });

  await assertJson(response, 200, { ok: true, message: NOTIFY_OK });
  assert.equal(env.DB.rows.size, 1);
  assert.equal(env.DB.rows.get("person@example.com").email, "person@example.com");
});

test("a non-POST method is 405 with Allow: POST", async () => {
  const env = makeEnv();

  const response = await call(env, "/api/notify", { method: "GET" });

  assert.equal(response.status, 405);
  assert.equal(response.headers.get("allow"), "POST");
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal((await response.json()).ok, false);
});

test("a wrong Origin is 403", async () => {
  const env = makeEnv();

  const response = await call(env, "/api/notify", { origin: "https://evil.example" });

  assert.equal(response.status, 403);
  assert.equal((await response.json()).ok, false);
  assert.equal(env.DB.rows.size, 0);
});

test("a missing Origin is 403", async () => {
  const env = makeEnv();

  const response = await call(env, "/api/notify", { origin: null });

  assert.equal(response.status, 403);
  assert.equal((await response.json()).ok, false);
});

test("a non-JSON body is 400", async () => {
  const env = makeEnv();

  const response = await call(env, "/api/notify", {
    contentType: "text/plain",
    body: JSON.stringify({ email: "person@example.com" }),
  });

  assert.equal(response.status, 400);
  assert.equal((await response.json()).ok, false);
  assert.equal(env.DB.rows.size, 0);
});

test("an oversize body is 400", async () => {
  const env = makeEnv();

  const response = await call(env, "/api/notify", {
    body: JSON.stringify({ email: "person@example.com", pad: "x".repeat(3000) }),
  });

  assert.equal(response.status, 400);
  assert.equal((await response.json()).ok, false);
  assert.equal(env.DB.rows.size, 0);
});

test("a declared Content-Length over the limit is 400", async () => {
  const env = makeEnv();
  const request = {
    method: "POST",
    url: "https://nuhk.dev/api/notify",
    headers: new Headers({
      Origin: ALLOWED_ORIGIN,
      "Content-Type": "application/json",
      "Content-Length": "4096",
    }),
    text: async () => JSON.stringify({ email: "person@example.com" }),
  };

  const response = await worker.fetch(request, env);

  assert.equal(response.status, 400);
  assert.equal(env.DB.rows.size, 0);
});

test("a missing or non-string email is 400", async () => {
  const env = makeEnv();

  for (const body of ["{}", '{"email": 5}', '{"email": null}', '{"email": ["a@x.com"]}', "[]", "null"]) {
    const response = await call(env, "/api/notify", { body });
    assert.equal(response.status, 400, `body ${body}`);
    assert.equal((await response.json()).ok, false, `body ${body}`);
  }

  assert.equal(env.DB.rows.size, 0);
});

test("bad email addresses are 400", async () => {
  const env = makeEnv();
  const bad = [
    "ab", // too short
    "plainaddress", // no @
    "a@@x.com", // two @
    "@x.com", // empty local part
    "a@x", // domain has no dot
    "a@.com", // empty label
    "a@x..com", // empty label
    "a b@x.com", // space
    "a\nb@x.com", // control character
    "a<b@x.com", // forbidden character
    'a"b@x.com', // forbidden character
    "a;b@x.com", // forbidden character
    "a\\b@x.com", // forbidden character
    `${"a".repeat(65)}@x.com`, // local part too long
    `${"a".repeat(64)}@${"b".repeat(190)}.com`, // longer than 254
  ];

  for (const email of bad) {
    const response = await call(env, "/api/notify", { body: JSON.stringify({ email }) });
    assert.equal(response.status, 400, JSON.stringify(email));
    assert.equal((await response.json()).ok, false, JSON.stringify(email));
  }

  assert.equal(env.DB.rows.size, 0);
});

test("a full list answers 503 without inserting", async () => {
  const rows = [];
  for (let i = 0; i < 20000; i++) {
    rows.push({ email: `user${i}@example.com`, added_at: "2026-01-01" });
  }
  const env = makeEnv(rows);

  const response = await call(env, "/api/notify", {
    body: JSON.stringify({ email: "new@example.com" }),
  });

  await assertJson(response, 503, { ok: false, message: FULL });
  assert.equal(env.DB.rows.size, 20000);
  assert.equal(env.DB.rows.has("new@example.com"), false);
  assert.equal(env.EMAIL.calls.length, 0);
});

test("the daily confirmation cap answers 503 without inserting or emailing", async () => {
  const now = new Date().toISOString();
  const rows = [];
  for (let i = 0; i < MAX_CONFIRMATIONS_PER_DAY; i++) {
    rows.push({
      email: `user${i}@example.com`,
      added_at: dayOffset(0),
      confirmed_at: null,
      token: `t${i}`,
      last_sent_at: now,
    });
  }
  const env = makeEnv(rows);

  const response = await call(env, "/api/notify", {
    body: JSON.stringify({ email: "new@example.com" }),
  });

  await assertJson(response, 503, { ok: false, message: TOO_MANY_SIGNUPS });
  assert.equal(env.DB.rows.size, MAX_CONFIRMATIONS_PER_DAY);
  assert.equal(env.DB.rows.has("new@example.com"), false);
  assert.equal(env.EMAIL.calls.length, 0);
});

test("the daily cap counts only unconfirmed rows sent today", async () => {
  const now = new Date().toISOString();
  const rows = [];
  for (let i = 0; i < MAX_CONFIRMATIONS_PER_DAY - 1; i++) {
    rows.push({
      email: `user${i}@example.com`,
      added_at: dayOffset(0),
      confirmed_at: null,
      token: `t${i}`,
      last_sent_at: now,
    });
  }
  // Old sends and already-confirmed rows do not count toward today's cap.
  rows.push({
    email: "old@example.com",
    added_at: dayOffset(3),
    confirmed_at: null,
    token: "old",
    last_sent_at: isoHoursAgo(48),
  });
  rows.push({
    email: "confirmed@example.com",
    added_at: dayOffset(0),
    confirmed_at: dayOffset(0),
    token: "confirmed",
    last_sent_at: now,
  });
  const env = makeEnv(rows);

  const response = await call(env, "/api/notify", {
    body: JSON.stringify({ email: "new@example.com" }),
  });

  await assertJson(response, 200, { ok: true, message: NOTIFY_OK });
  assert.equal(env.DB.rows.size, MAX_CONFIRMATIONS_PER_DAY + 2);
  assert.equal(env.EMAIL.calls.length, 1);
});

test("the rate limiter answering no is 429 with no DB write", async () => {
  const env = makeEnv();
  env.NOTIFY_LIMIT = {
    async limit() {
      return { success: false };
    },
  };

  const response = await call(env, "/api/notify");

  await assertJson(response, 429, { ok: false, message: TOO_MANY_TRIES });
  assert.equal(env.DB.prepared, 0);
  assert.equal(env.DB.rows.size, 0);
  assert.equal(env.EMAIL.calls.length, 0);
});

test("a passed rate limit lets the sign-up through", async () => {
  const env = makeEnv();
  const keys = [];
  env.NOTIFY_LIMIT = {
    async limit({ key }) {
      keys.push(key);
      return { success: true };
    },
  };

  const response = await worker.fetch(
    makeRequest("/api/notify", { headers: { "cf-connecting-ip": "203.0.113.7" } }),
    env
  );

  await assertJson(response, 200, { ok: true, message: NOTIFY_OK });
  assert.deepEqual(keys, ["203.0.113.7"]);
  assert.equal(env.EMAIL.calls.length, 1);
});

test("a lost insert race answers 200 without a second email", async () => {
  const env = makeEnv();
  env.DB.state.insertConflict = true;

  const response = await call(env, "/api/notify");

  await assertJson(response, 200, { ok: true, message: NOTIFY_OK });
  assert.equal(env.DB.rows.size, 1);
  assert.equal(env.EMAIL.calls.length, 0);
});

test("other paths, including /api/remove, are served by ASSETS", async () => {
  const env = makeEnv();
  let seen = null;
  env.ASSETS.fetch = async (request) => {
    seen = request;
    return new Response("asset", { status: 200 });
  };

  const request = new Request("https://nuhk.dev/about");
  const response = await worker.fetch(request, env);

  assert.equal(response.status, 200);
  assert.equal(await response.text(), "asset");
  assert.equal(seen, request);
});

test("a D1 error answers 500", async () => {
  const env = makeEnv();
  env.DB = {
    prepare() {
      throw new Error("boom");
    },
  };

  const response = await call(env, "/api/notify");

  await assertJson(response, 500, { ok: false, message: GENERIC_ERROR });
});

test("there is no open removal endpoint: POST /api/remove deletes nothing", async () => {
  const env = makeEnv();
  await worker.fetch(
    new Request("https://nuhk.dev/api/notify", {
      method: "POST",
      headers: { Origin: ALLOWED_ORIGIN, "Content-Type": "application/json" },
      body: JSON.stringify({ email: "keep@example.com" }),
    }),
    env
  );
  env.ASSETS.fetch = async () => new Response("not found", { status: 404 });
  const response = await worker.fetch(
    new Request("https://nuhk.dev/api/remove", {
      method: "POST",
      headers: { Origin: ALLOWED_ORIGIN, "Content-Type": "application/json" },
      body: JSON.stringify({ email: "keep@example.com" }),
    }),
    env
  );
  assert.equal(response.status, 404);
  const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM subscribers").first();
  assert.equal(Number(n.n), 1);
});

// ---------------------------------------------------------------------------
// Notify: confirmation email.

test("a new address gets one email with both links and List-Unsubscribe headers", async () => {
  const env = makeEnv();

  const response = await call(env, "/api/notify", {
    body: JSON.stringify({ email: "person@example.com" }),
  });

  await assertJson(response, 200, { ok: true, message: NOTIFY_OK });
  assert.equal(env.DB.rows.size, 1);
  assert.equal(env.EMAIL.calls.length, 1);

  const row = env.DB.rows.get("person@example.com");
  const message = env.EMAIL.calls[0];

  assert.equal(message.to, "person@example.com");
  assert.deepEqual(message.from, { email: "notify@nuhk.dev", name: "Nuhk" });
  assert.equal(message.subject, "Confirm your email for Nuhk");

  const confirmLink = `https://nuhk.dev/confirm?t=${row.token}`;
  const unsubscribeLink = `https://nuhk.dev/unsubscribe?t=${row.token}`;

  assert.ok(message.text.includes("Someone, hopefully you, asked to be told when Nuhk launches."));
  assert.ok(message.text.includes(`Confirm your address: ${confirmLink}`));
  assert.ok(
    message.text.includes(
      "If this wasn't you, ignore this email. We delete addresses that aren't confirmed within 7 days."
    )
  );
  assert.ok(message.text.includes("Nuhk: your spook, working for you. https://nuhk.dev"));
  assert.ok(message.text.includes(`Remove your address from the list: ${unsubscribeLink}`));

  assert.ok(message.html.includes(confirmLink));
  assert.ok(message.html.includes(unsubscribeLink));
  assert.ok(!/<img\b/i.test(message.html), "the email carries no images");

  assert.equal(message.headers["List-Unsubscribe"], `<${unsubscribeLink}>`);
  assert.equal(message.headers["List-Unsubscribe-Post"], ONE_CLICK);
});

test("the same address again within 24 hours sends no second email", async () => {
  const env = makeEnv();

  const first = await call(env, "/api/notify", {
    body: JSON.stringify({ email: "person@example.com" }),
  });
  const second = await call(env, "/api/notify", {
    body: JSON.stringify({ email: "Person@Example.com" }),
  });

  await assertJson(first, 200, { ok: true, message: NOTIFY_OK });
  await assertJson(second, 200, { ok: true, message: NOTIFY_OK });
  assert.equal(env.EMAIL.calls.length, 1);
});

test("after 24 hours the same token is sent again", async () => {
  const env = makeEnv();

  await call(env, "/api/notify", {
    body: JSON.stringify({ email: "person@example.com" }),
  });
  const row = env.DB.rows.get("person@example.com");
  const token = row.token;

  row.last_sent_at = isoHoursAgo(25);

  const response = await call(env, "/api/notify", {
    body: JSON.stringify({ email: "person@example.com" }),
  });

  await assertJson(response, 200, { ok: true, message: NOTIFY_OK });
  assert.equal(env.EMAIL.calls.length, 2);
  assert.equal(tokenFromEmail(env.EMAIL.calls[1]), token);
  assert.equal(env.DB.rows.get("person@example.com").token, token);
  assert.ok(Date.parse(row.last_sent_at) > Date.now() - 60 * 1000);
});

test("a confirmed address gets no email", async () => {
  const env = makeEnv([
    seedRow({ confirmed_at: "2026-01-01", last_sent_at: isoHoursAgo(48) }),
  ]);

  const response = await call(env, "/api/notify", {
    body: JSON.stringify({ email: "person@example.com" }),
  });

  await assertJson(response, 200, { ok: true, message: NOTIFY_OK });
  assert.equal(env.EMAIL.calls.length, 0);
  assert.equal(env.DB.rows.get("person@example.com").confirmed_at, "2026-01-01");
});

test("a send failure answers 502 and removes the new row", async () => {
  const env = makeEnv();
  env.EMAIL.state.throwOnSend = true;

  const response = await call(env, "/api/notify", {
    body: JSON.stringify({ email: "person@example.com" }),
  });

  await assertJson(response, 502, { ok: false, message: SEND_FAILED });
  assert.equal(env.DB.rows.size, 0);
  assert.equal(env.EMAIL.calls.length, 1);
});

test("a send failure on a resend answers 502 and keeps the row", async () => {
  const lastSent = isoHoursAgo(25);
  const env = makeEnv([seedRow({ last_sent_at: lastSent })]);
  env.EMAIL.state.throwOnSend = true;

  const response = await call(env, "/api/notify", {
    body: JSON.stringify({ email: "person@example.com" }),
  });

  await assertJson(response, 502, { ok: false, message: SEND_FAILED });
  assert.equal(env.DB.rows.size, 1);
  assert.equal(env.DB.rows.get("person@example.com").last_sent_at, lastSent);
});

// ---------------------------------------------------------------------------
// Confirm.

test("GET /confirm changes nothing and shows the confirm page", async () => {
  const env = makeEnv([seedRow()]);

  const response = await call(env, "/confirm?t=" + "A".repeat(43), {
    method: "GET",
    origin: null,
  });

  await assertHtmlPage(response, 200, [
    "Confirm your address",
    ">Confirm<",
    "https://nuhk.dev",
  ]);
  assert.equal(env.DB.rows.get("person@example.com").confirmed_at, null);
  assert.equal(env.EMAIL.calls.length, 0);
});

test("GET /confirm with a malformed token is 404 with no DB call", async () => {
  const env = makeEnv();

  const response = await call(env, "/confirm?t=bad", { method: "GET", origin: null });

  await assertHtmlPage(response, 404, ["This link isn't valid"]);
  assert.equal(env.DB.prepared, 0);
});

test("GET /confirm with an unknown well-formed token is 404", async () => {
  const env = makeEnv();

  const response = await call(env, "/confirm?t=" + "B".repeat(43), {
    method: "GET",
    origin: null,
  });

  await assertHtmlPage(response, 404, ["This link isn't valid"]);
  assert.equal(env.DB.prepared, 1);
});

test("POST /confirm sets confirmed_at and shows the success page", async () => {
  const env = makeEnv([seedRow()]);

  const response = await call(env, "/confirm", form("A".repeat(43)));

  await assertHtmlPage(response, 200, [
    "You're on the list.",
    "We'll email you when Nuhk launches and when major releases drop.",
  ]);
  assert.equal(
    env.DB.rows.get("person@example.com").confirmed_at,
    new Date().toISOString().slice(0, 10)
  );
});

test("POST /confirm on an already-confirmed row is still success", async () => {
  const env = makeEnv([seedRow({ confirmed_at: "2026-01-01" })]);

  const response = await call(env, "/confirm", form("A".repeat(43)));

  await assertHtmlPage(response, 200, ["You're on the list."]);
  assert.equal(env.DB.rows.get("person@example.com").confirmed_at, "2026-01-01");
});

test("POST /confirm with an unknown token is 404", async () => {
  const env = makeEnv([seedRow()]);

  const response = await call(env, "/confirm", form("B".repeat(43)));

  await assertHtmlPage(response, 404, ["This link isn't valid"]);
  assert.equal(env.DB.rows.size, 1);
});

test("POST /confirm with a malformed token is 404 with no DB call", async () => {
  const env = makeEnv();

  const response = await call(env, "/confirm", form("bad"));

  await assertHtmlPage(response, 404, ["This link isn't valid"]);
  assert.equal(env.DB.prepared, 0);
});

// ---------------------------------------------------------------------------
// Unsubscribe.

test("GET /unsubscribe changes nothing and shows the remove page", async () => {
  const env = makeEnv([seedRow()]);

  const response = await call(env, "/unsubscribe?t=" + "A".repeat(43), {
    method: "GET",
    origin: null,
  });

  await assertHtmlPage(response, 200, [
    "Remove your address",
    "We'll delete your address and won't email you again.",
    ">Remove my address<",
  ]);
  assert.equal(env.DB.rows.size, 1);
});

test("POST /unsubscribe deletes the row and shows the success page", async () => {
  const env = makeEnv([seedRow()]);

  const response = await call(env, "/unsubscribe", form("A".repeat(43)));

  await assertHtmlPage(response, 200, [
    "Your address is gone.",
    "We won't email you again.",
  ]);
  assert.equal(env.DB.rows.size, 0);
});

test("the one-click unsubscribe body deletes the row and answers 200 text", async () => {
  const env = makeEnv([seedRow()]);

  const response = await call(env, "/unsubscribe?t=" + "A".repeat(43), {
    contentType: "application/x-www-form-urlencoded",
    body: ONE_CLICK,
  });

  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "text/plain; charset=utf-8");
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(env.DB.rows.size, 0);
});

test("unsubscribing an unknown well-formed token is the same 200 page", async () => {
  const env = makeEnv();

  const response = await call(env, "/unsubscribe", form("B".repeat(43)));

  await assertHtmlPage(response, 200, ["Your address is gone."]);
});

test("POST /unsubscribe with a malformed token is 404 with no DB call", async () => {
  const env = makeEnv();

  const response = await call(env, "/unsubscribe", form("bad"));

  await assertHtmlPage(response, 404, ["This link isn't valid"]);
  assert.equal(env.DB.prepared, 0);
});

test("one-click with a malformed query token is 404 with no DB call", async () => {
  const env = makeEnv();

  const response = await call(env, "/unsubscribe?t=bad", {
    contentType: "application/x-www-form-urlencoded",
    body: ONE_CLICK,
  });

  await assertHtmlPage(response, 404, ["This link isn't valid"]);
  assert.equal(env.DB.prepared, 0);
});

// ---------------------------------------------------------------------------
// Route rules shared by /confirm and /unsubscribe.

test("bodies over 2048 bytes are 400", async () => {
  const env = makeEnv();

  for (const path of ["/confirm", "/unsubscribe"]) {
    const response = await call(env, path, {
      contentType: "application/x-www-form-urlencoded",
      body: "t=" + "a".repeat(3000),
    });
    assert.equal(response.status, 400, path);
  }

  assert.equal(env.DB.prepared, 0);
});

test("other methods on /confirm and /unsubscribe are 405 with Allow: GET, POST", async () => {
  const env = makeEnv();

  for (const path of ["/confirm", "/unsubscribe"]) {
    for (const method of ["PUT", "DELETE", "PATCH"]) {
      const response = await call(env, path, { method, body: "" });
      assert.equal(response.status, 405, `${method} ${path}`);
      assert.equal(response.headers.get("allow"), "GET, POST");
    }
  }
});

test("the confirm and unsubscribe pages carry the strict CSP header", async () => {
  const env = makeEnv([seedRow()]);
  const token = "A".repeat(43);

  const pages = [
    await call(env, `/confirm?t=${token}`, { method: "GET", origin: null }),
    await call(env, `/unsubscribe?t=${token}`, { method: "GET", origin: null }),
    await call(env, "/confirm?t=bad", { method: "GET", origin: null }),
    await call(env, "/confirm", form(token)),
    await call(env, "/unsubscribe", form(token)),
  ];

  for (const response of pages) {
    assert.equal(response.headers.get("content-security-policy"), CSP);
    assert.equal(response.headers.get("cache-control"), "no-store");
  }
});

// ---------------------------------------------------------------------------
// Clean-up.

test("scheduled deletes only unconfirmed rows older than 7 days", async () => {
  const env = makeEnv([
    seedRow({ email: "old-unconfirmed@example.com", added_at: dayOffset(8), token: "A".repeat(43) }),
    seedRow({ email: "edge-unconfirmed@example.com", added_at: dayOffset(7), token: "B".repeat(43) }),
    seedRow({ email: "new-unconfirmed@example.com", added_at: dayOffset(1), token: "C".repeat(43) }),
    seedRow({
      email: "old-confirmed@example.com",
      added_at: dayOffset(30),
      confirmed_at: dayOffset(29),
      token: "D".repeat(43),
    }),
  ]);

  await worker.scheduled({}, env, {});

  assert.equal(env.DB.rows.has("old-unconfirmed@example.com"), false);
  assert.equal(env.DB.rows.has("edge-unconfirmed@example.com"), true);
  assert.equal(env.DB.rows.has("new-unconfirmed@example.com"), true);
  assert.equal(env.DB.rows.has("old-confirmed@example.com"), true);
});

// ---------------------------------------------------------------------------
// Privacy: no route logs an address or a token.

test("no route logs an email address or a token", async () => {
  const env = makeEnv();
  const messages = [];
  const originalLog = console.log;
  const originalError = console.error;

  console.log = (...args) => messages.push(args);
  console.error = (...args) => messages.push(args);

  try {
    const email = "private.person@example.com";
    const notify = await call(env, "/api/notify", {
      body: JSON.stringify({ email }),
    });
    const token = env.DB.rows.get(email).token;

    await call(env, `/confirm?t=${token}`, { method: "GET", origin: null });
    await call(env, "/confirm", form(token));
    await call(env, "/unsubscribe", form(token));

    assert.equal(notify.status, 200);
    const logged = JSON.stringify(messages);
    assert.ok(!logged.includes(email), "the address was logged");
    assert.ok(!logged.includes(token), "the token was logged");
  } finally {
    console.log = originalLog;
    console.error = originalError;
  }
});

// ---------------------------------------------------------------------------
// Token helpers.

test("tokens are 43-character base64url values", () => {
  for (let i = 0; i < 20; i++) {
    const token = newToken();
    assert.match(token, /^[A-Za-z0-9_-]{43}$/);
    assert.equal(isValidToken(token), true);
  }

  for (const bad of ["", "a", "a".repeat(42), "a".repeat(44), "a".repeat(42) + "=", "a".repeat(42) + "/"]) {
    assert.equal(isValidToken(bad), false, JSON.stringify(bad));
  }
});
