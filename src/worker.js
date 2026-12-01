// The notify list lives in D1. Everything except the two /api routes is
// served straight from the static assets in ./public.

export const ALLOWED_ORIGIN = "https://nuhk.dev";

const MAX_BODY_BYTES = 2048;
const MAX_SUBSCRIBERS = 20000;

const MESSAGES = {
  notify: "Thanks. We'll let you know when Nuhk launches.",
  remove: "If that address was on the list, it's gone.",
  full: "The list is full for now.",
  error: "Something went wrong. Please try again later.",
  badEmail: "Please enter a valid email address.",
  badRequest: "Invalid request.",
  method: "Method not allowed.",
  forbidden: "Forbidden.",
};

const FORBIDDEN_EMAIL_CHARS = /[<>()\[\],;:"\\]/;
const WHITESPACE_OR_CONTROL = /[\s\x00-\x1F\x7F]/;

function jsonResponse(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...headers,
    },
  });
}

function failure(message, status = 400, headers = {}) {
  return jsonResponse({ ok: false, message }, status, headers);
}

// Returns the trimmed address if it is acceptable, otherwise null.
export function validateEmail(value) {
  if (typeof value !== "string") return null;

  const email = value.trim();
  if (email.length < 3 || email.length > 254) return null;
  if (WHITESPACE_OR_CONTROL.test(email)) return null;
  if (FORBIDDEN_EMAIL_CHARS.test(email)) return null;

  const parts = email.split("@");
  if (parts.length !== 2) return null;

  const [local, domain] = parts;
  if (local.length === 0 || local.length > 64) return null;
  if (!domain.includes(".")) return null;
  if (domain.split(".").some((label) => label.length === 0)) return null;

  return email;
}

// Applies the rules shared by both endpoints and reads the address out of the
// request. Returns { error } on failure or { email } on success.
async function readEmail(request) {
  if (request.method !== "POST") {
    return { error: failure(MESSAGES.method, 405, { Allow: "POST" }) };
  }

  if (request.headers.get("origin") !== ALLOWED_ORIGIN) {
    return { error: failure(MESSAGES.forbidden, 403) };
  }

  const contentType = request.headers.get("content-type") || "";
  if (contentType.split(";")[0].trim().toLowerCase() !== "application/json") {
    return { error: failure(MESSAGES.badRequest, 400) };
  }

  const declaredLength = request.headers.get("content-length");
  if (declaredLength !== null) {
    const bytes = Number(declaredLength);
    if (!Number.isInteger(bytes) || bytes < 0 || bytes > MAX_BODY_BYTES) {
      return { error: failure(MESSAGES.badRequest, 400) };
    }
  }

  let text;
  try {
    text = await request.text();
  } catch {
    return { error: failure(MESSAGES.badRequest, 400) };
  }

  if (new TextEncoder().encode(text).length > MAX_BODY_BYTES) {
    return { error: failure(MESSAGES.badRequest, 400) };
  }

  let payload;
  try {
    payload = JSON.parse(text);
  } catch {
    return { error: failure(MESSAGES.badRequest, 400) };
  }

  if (payload === null || typeof payload !== "object" || Array.isArray(payload)) {
    return { error: failure(MESSAGES.badRequest, 400) };
  }

  const email = validateEmail(payload.email);
  if (!email) {
    return { error: failure(MESSAGES.badEmail, 400) };
  }

  return { email };
}

async function handleNotify(request, env) {
  const { error, email } = await readEmail(request);
  if (error) return error;

  try {
    const row = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM subscribers"
    ).first();
    const count = row && row.n != null ? Number(row.n) : 0;
    if (count >= MAX_SUBSCRIBERS) {
      return failure(MESSAGES.full, 503);
    }

    const addedAt = new Date().toISOString().slice(0, 10);
    await env.DB.prepare(
      "INSERT INTO subscribers (email, added_at) VALUES (?1, ?2) ON CONFLICT DO NOTHING"
    )
      .bind(email, addedAt)
      .run();

    return jsonResponse({ ok: true, message: MESSAGES.notify });
  } catch {
    return failure(MESSAGES.error, 500);
  }
}

async function handleRemove(request, env) {
  const { error, email } = await readEmail(request);
  if (error) return error;

  try {
    await env.DB.prepare("DELETE FROM subscribers WHERE email = ?1")
      .bind(email)
      .run();
    return jsonResponse({ ok: true, message: MESSAGES.remove });
  } catch {
    return failure(MESSAGES.error, 500);
  }
}

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);

    if (pathname === "/api/notify") return handleNotify(request, env);
    if (pathname === "/api/remove") return handleRemove(request, env);

    return env.ASSETS.fetch(request);
  },
};
