// The small HTML pages returned by /confirm and /unsubscribe. Their look is in
// public/pages.css on the style guide's tokens (public/style/tokens.css), both
// served as static files, with the style guide's favicon (/favicon.svg); the page
// loads no fonts, other images or scripts.

const PAGE_HEADERS = {
  "Content-Type": "text/html; charset=utf-8",
  "Cache-Control": "no-store",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "Content-Security-Policy":
    "default-src 'none'; style-src 'self'; img-src 'self' data:; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
};

function escapeHtml(value) {
  return String(value).replace(
    /[&<>"']/g,
    (character) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;",
      })[character]
  );
}

function layout({ heading, sentence, form = "", status = 200 }) {
  const body = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="referrer" content="no-referrer">
<title>${heading} — Nuhk</title>
<link rel="icon" type="image/svg+xml" href="/favicon.svg">
<link rel="stylesheet" href="/style/tokens.css">
<link rel="stylesheet" href="/pages.css">
</head>
<body>
<div class="flagrule" aria-hidden="true"><span></span><span></span><span></span></div>
<main>
<h1>${heading}</h1>
<p>${sentence}</p>
${form}
<p class="home"><a href="https://nuhk.dev">nuhk.dev</a></p>
</main>
<div class="flagrule" aria-hidden="true"><span></span><span></span><span></span></div>
</body>
</html>`;

  return new Response(body, { status, headers: PAGE_HEADERS });
}

function actionForm(action, label, token) {
  return `<form method="post" action="${action}">
<input type="hidden" name="t" value="${escapeHtml(token)}">
<button type="submit">${label}</button>
</form>`;
}

export function confirmPage(token) {
  return layout({
    heading: "Confirm your address",
    sentence: "Click the button below to confirm this address.",
    form: actionForm("/confirm", "Confirm", token),
  });
}

export function unsubscribePage(token) {
  return layout({
    heading: "Remove your address",
    sentence: "We'll delete your address and won't email you again.",
    form: actionForm("/unsubscribe", "Remove my address", token),
  });
}

export function invalidPage() {
  return layout({
    heading: "This link isn't valid",
    sentence: "It may have been used already, or the address was removed.",
    status: 404,
  });
}

export function confirmSuccessPage() {
  return layout({
    heading: "You're on the list.",
    sentence: "We'll email you when Nuhk launches and when major releases drop.",
  });
}

export function unsubscribeSuccessPage() {
  return layout({
    heading: "Your address is gone.",
    sentence: "We won't email you again.",
  });
}

export function oneClickResponse() {
  return new Response("Unsubscribed.", {
    status: 200,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

export { PAGE_HEADERS };
