// The notify list lives in D1. Everything except the notify, confirm and
// unsubscribe routes is served straight from the static assets in ./public.

import { confirmationEmail } from "./email.js";
import {
  confirmPage,
  unsubscribePage,
  invalidPage,
  confirmSuccessPage,
  unsubscribeSuccessPage,
  oneClickResponse,
} from "./pages.js";

export const ALLOWED_ORIGIN = "https://nuhk.dev";

const MAX_BODY_BYTES = 2048;
const MAX_SUBSCRIBERS = 20000;
export const MAX_CONFIRMATIONS_PER_DAY = 200;
const DAY_MS = 24 * 60 * 60 * 1000;
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const ONE_CLICK = "List-Unsubscribe=One-Click";

const MESSAGES = {
  notify: "Check your inbox: we've sent you a link to confirm your address.",
  full: "The list is full for now.",
  error: "Something went wrong. Please try again later.",
  badEmail: "Please enter a valid email address.",
  badRequest: "Invalid request.",
  method: "Method not allowed.",
  forbidden: "Forbidden.",
  sendFailed:
    "We couldn't send the confirmation email. Please try again later.",
  tooManySignups: "Too many sign-ups today. Please try again tomorrow.",
  tooManyTries: "Too many tries. Please wait a minute and try again.",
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

function textResponse(body, status = 200, headers = {}) {
  return new Response(body, {
    status,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-store",
      ...headers,
    },
  });
}

function failure(message, status = 400, headers = {}) {
  return jsonResponse({ ok: false, message }, status, headers);
}

function methodNotAllowed() {
  return textResponse(MESSAGES.method, 405, { Allow: "GET, POST" });
}

function today() {
  return new Date().toISOString().slice(0, 10);
}

// D1 reports a lost insert race as a UNIQUE / PRIMARY KEY constraint failure.
function isConstraintError(error) {
  const message = String(error && error.message ? error.message : error);
  return /UNIQUE constraint failed|PRIMARY KEY|SQLITE_CONSTRAINT/i.test(message);
}

// 32 random bytes as unpadded base64url: 43 characters.
export function newToken() {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function isValidToken(value) {
  return typeof value === "string" && TOKEN_PATTERN.test(value);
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

// Applies the rules shared by the notify endpoint and reads the address out of
// the request. Returns { error } on failure or { email } on success.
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

async function sendConfirmation(env, email, token) {
  const { subject, text, html } = confirmationEmail({ token });
  await env.EMAIL.send({
    to: email,
    from: { email: "notify@nuhk.dev", name: "Nuhk" },
    subject,
    text,
    html,
    headers: {
      "List-Unsubscribe": `<https://nuhk.dev/unsubscribe?t=${token}>`,
      "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
    },
  });
}

async function handleNotify(request, env) {
  const { error, email } = await readEmail(request);
  if (error) return error;

  try {
    // Per-visitor limit. Skipped when the binding is absent (tests, local runs).
    if (env.NOTIFY_LIMIT) {
      const { success } = await env.NOTIFY_LIMIT.limit({
        key: request.headers.get("cf-connecting-ip") || "unknown",
      });
      if (!success) return failure(MESSAGES.tooManyTries, 429);
    }

    const row = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM subscribers"
    ).first();
    const count = row && row.n != null ? Number(row.n) : 0;
    if (count >= MAX_SUBSCRIBERS) {
      return failure(MESSAGES.full, 503);
    }

    const todayRow = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM subscribers WHERE confirmed_at IS NULL AND last_sent_at >= ?1"
    )
      .bind(today())
      .first();
    const sentToday = todayRow && todayRow.n != null ? Number(todayRow.n) : 0;
    if (sentToday >= MAX_CONFIRMATIONS_PER_DAY) {
      return failure(MESSAGES.tooManySignups, 503);
    }

    const existing = await env.DB.prepare(
      "SELECT email, added_at, confirmed_at, token, last_sent_at FROM subscribers WHERE email = ?1"
    )
      .bind(email)
      .first();

    if (!existing) {
      const token = newToken();
      const now = new Date().toISOString();
      const addedAt = now.slice(0, 10);

      try {
        await env.DB.prepare(
          "INSERT INTO subscribers (email, added_at, confirmed_at, token, last_sent_at) VALUES (?1, ?2, NULL, ?3, ?4)"
        )
          .bind(email, addedAt, token, now)
          .run();
      } catch (error) {
        // Another sign-up inserted this address first. Treat it as the usual
        // "already sent within 24 hours": no second email, normal 200.
        if (isConstraintError(error)) {
          return jsonResponse({ ok: true, message: MESSAGES.notify });
        }
        throw error;
      }

      try {
        await sendConfirmation(env, email, token);
      } catch {
        await env.DB.prepare(
          "DELETE FROM subscribers WHERE token = ?1"
        )
          .bind(token)
          .run();
        return failure(MESSAGES.sendFailed, 502);
      }

      return jsonResponse({ ok: true, message: MESSAGES.notify });
    }

    if (existing.confirmed_at != null) {
      return jsonResponse({ ok: true, message: MESSAGES.notify });
    }

    const lastSent = Date.parse(existing.last_sent_at);
    const due = !Number.isFinite(lastSent) || Date.now() - lastSent > DAY_MS;
    if (due) {
      try {
        await sendConfirmation(env, email, existing.token);
      } catch {
        return failure(MESSAGES.sendFailed, 502);
      }

      await env.DB.prepare(
        "UPDATE subscribers SET last_sent_at = ?1 WHERE email = ?2"
      )
        .bind(new Date().toISOString(), email)
        .run();
    }

    return jsonResponse({ ok: true, message: MESSAGES.notify });
  } catch {
    return failure(MESSAGES.error, 500);
  }
}

// Reads a form body and rejects anything over the limit. Returns
// { ok: false } on failure or { ok: true, text } on success.
async function readLimitedBody(request) {
  let text;
  try {
    text = await request.text();
  } catch {
    return { ok: false };
  }

  if (new TextEncoder().encode(text).length > MAX_BODY_BYTES) {
    return { ok: false };
  }

  return { ok: true, text };
}

async function findRowByToken(env, token) {
  return env.DB.prepare(
    "SELECT email FROM subscribers WHERE token = ?1"
  )
    .bind(token)
    .first();
}

async function handleConfirm(request, env) {
  if (request.method === "GET") {
    const token = new URL(request.url).searchParams.get("t");
    if (!isValidToken(token)) return invalidPage();

    try {
      const row = await findRowByToken(env, token);
      if (!row) return invalidPage();
    } catch {
      return textResponse(MESSAGES.error, 500);
    }

    return confirmPage(token);
  }

  if (request.method !== "POST") return methodNotAllowed();

  const body = await readLimitedBody(request);
  if (!body.ok) return textResponse(MESSAGES.badRequest, 400);

  const token = new URLSearchParams(body.text).get("t");
  if (!isValidToken(token)) return invalidPage();

  try {
    const row = await env.DB.prepare(
      "SELECT confirmed_at FROM subscribers WHERE token = ?1"
    )
      .bind(token)
      .first();

    if (!row) return invalidPage();

    if (row.confirmed_at == null) {
      await env.DB.prepare(
        "UPDATE subscribers SET confirmed_at = ?1 WHERE token = ?2"
      )
        .bind(today(), token)
        .run();
    }
  } catch {
    return textResponse(MESSAGES.error, 500);
  }

  return confirmSuccessPage();
}

async function handleUnsubscribe(request, env) {
  if (request.method === "GET") {
    const token = new URL(request.url).searchParams.get("t");
    if (!isValidToken(token)) return invalidPage();

    try {
      const row = await findRowByToken(env, token);
      if (!row) return invalidPage();
    } catch {
      return textResponse(MESSAGES.error, 500);
    }

    return unsubscribePage(token);
  }

  if (request.method !== "POST") return methodNotAllowed();

  const body = await readLimitedBody(request);
  if (!body.ok) return textResponse(MESSAGES.badRequest, 400);

  const oneClick = body.text === ONE_CLICK;
  const token = oneClick
    ? new URL(request.url).searchParams.get("t")
    : new URLSearchParams(body.text).get("t");

  if (!isValidToken(token)) return invalidPage();

  try {
    await env.DB.prepare("DELETE FROM subscribers WHERE token = ?1")
      .bind(token)
      .run();
  } catch {
    return textResponse(MESSAGES.error, 500);
  }

  return oneClick ? oneClickResponse() : unsubscribeSuccessPage();
}

async function handleScheduled(controller, env) {
  const cutoff = new Date(Date.now() - 7 * DAY_MS)
    .toISOString()
    .slice(0, 10);

  await env.DB.prepare(
    "DELETE FROM subscribers WHERE confirmed_at IS NULL AND added_at < ?1"
  )
    .bind(cutoff)
    .run();
}

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);

    if (pathname === "/api/notify") return handleNotify(request, env);
    if (pathname === "/confirm") return handleConfirm(request, env);
    if (pathname === "/unsubscribe") return handleUnsubscribe(request, env);

    return env.ASSETS.fetch(request);
  },

  async scheduled(controller, env) {
    return handleScheduled(controller, env);
  },
};
