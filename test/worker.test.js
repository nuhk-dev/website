import test from "node:test";
import assert from "node:assert/strict";

import worker, { ALLOWED_ORIGIN } from "../src/worker.js";

const NOTIFY_OK = "Thanks. We'll let you know when Nuhk launches.";
const REMOVE_OK = "If that address was on the list, it's gone.";
const FULL = "The list is full for now.";
const GENERIC_ERROR = "Something went wrong. Please try again later.";

// An in-memory stand-in for D1 that understands the three statements the
// Worker issues. Email keys are lower-cased, like the NOCASE column.
function makeDb(initialRows = []) {
  const rows = new Map();
  for (const row of initialRows) {
    rows.set(row.email.toLowerCase(), { email: row.email, added_at: row.added_at });
  }

  return {
    rows,
    prepare(sql) {
      const statement = {
        sql,
        params: [],
        bind(...args) {
          this.params = args;
          return this;
        },
        async run() {
          if (sql.startsWith("INSERT INTO subscribers")) {
            const [email, addedAt] = this.params;
            const key = email.toLowerCase();
            if (!rows.has(key)) rows.set(key, { email, added_at: addedAt });
            return { success: true };
          }
          if (sql.startsWith("DELETE FROM subscribers")) {
            const [email] = this.params;
            const deleted = rows.delete(email.toLowerCase());
            return { success: true, meta: { changes: deleted ? 1 : 0 } };
          }
          throw new Error(`Unsupported run statement: ${sql}`);
        },
        async first() {
          if (sql.startsWith("SELECT COUNT(*)")) {
            return { n: rows.size };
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

function makeEnv(initialRows = []) {
  return {
    DB: makeDb(initialRows),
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

async function assertJson(response, status, body) {
  assert.equal(response.status, status);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.get("content-type"), "application/json; charset=utf-8");
  assert.deepEqual(await response.json(), body);
}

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

test("remove deletes an address case-insensitively", async () => {
  const env = makeEnv([{ email: "a@x.com", added_at: "2026-01-01" }]);

  const response = await call(env, "/api/remove", {
    body: JSON.stringify({ email: "A@X.com" }),
  });

  await assertJson(response, 200, { ok: true, message: REMOVE_OK });
  assert.equal(env.DB.rows.size, 0);
});

test("removing an unknown address answers the same", async () => {
  const env = makeEnv();

  const response = await call(env, "/api/remove", {
    body: JSON.stringify({ email: "nobody@example.com" }),
  });

  await assertJson(response, 200, { ok: true, message: REMOVE_OK });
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
});

test("other paths are served by ASSETS", async () => {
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

test("a D1 error on remove answers 500", async () => {
  const env = makeEnv();
  env.DB = {
    prepare() {
      throw new Error("boom");
    },
  };

  const response = await call(env, "/api/remove");

  await assertJson(response, 500, { ok: false, message: GENERIC_ERROR });
});
