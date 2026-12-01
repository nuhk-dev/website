// The small HTML pages returned by /confirm and /unsubscribe. Colours, fonts
// and the blue-black-white rule are copied from public/index.html; the page
// loads no fonts, images or scripts.

const PAGE_HEADERS = {
  "Content-Type": "text/html; charset=utf-8",
  "Cache-Control": "no-store",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "Content-Security-Policy":
    "default-src 'none'; style-src 'unsafe-inline'; img-src data:; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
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

const STYLE = `
:root {
  --bg: #eef1f6; --surface: #fbfcfe; --line: #cbd3e1;
  --fg: #18223a; --muted: #56627c; --accent: #3853b8; --accent-soft: #dde4fa;
  --hat: #0b1122; --hat-edge: #0b1122; --on-video: #f3f6ff;
  --display: "Bricolage Grotesque", "Avenir Next", system-ui, sans-serif;
  --body: "Figtree", "Avenir Next", system-ui, sans-serif;
  color-scheme: light;
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #111828; --surface: #192238; --line: #34405b;
    --fg: #e9eefb; --muted: #a3afc8; --accent: #9db2ff; --accent-soft: #27345f;
    --hat: #0b1122; --hat-edge: #9db2ff; --on-video: #f3f6ff;
    color-scheme: dark;
  }
}
*, *::before, *::after { box-sizing: border-box; }
html { -webkit-text-size-adjust: 100%; }
body {
  margin: 0;
  min-height: 100vh;
  min-height: 100svh;
  display: flex;
  flex-direction: column;
  background: var(--bg);
  color: var(--fg);
  font-family: var(--body);
  font-size: 16px;
  line-height: 1.45;
  -webkit-font-smoothing: antialiased;
}
.flagrule {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  height: 6px;
  flex: none;
  outline: 1px solid var(--line);
  outline-offset: -1px;
}
.flagrule span:nth-child(1) { background: #0072ce; }
.flagrule span:nth-child(2) { background: #000000; }
.flagrule span:nth-child(3) { background: #ffffff; }
main {
  flex: 1 1 auto;
  width: 100%;
  max-width: 34rem;
  margin-inline: auto;
  padding: clamp(28px, 8vmin, 72px) clamp(20px, 5vw, 40px);
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 1rem;
}
h1 {
  margin: 0;
  font-family: var(--display);
  font-weight: 800;
  font-size: clamp(1.8rem, 5vw, 2.6rem);
  line-height: 1.1;
  letter-spacing: -.02em;
}
p { margin: 0; font-size: clamp(1rem, 1.4vw, 1.1rem); }
form { margin: .5rem 0 0; }
button {
  padding: .62em 1.2em;
  border: 1px solid var(--accent);
  border-radius: 10px;
  background: var(--accent);
  color: #ffffff;
  font: inherit;
  font-weight: 600;
  cursor: pointer;
}
@media (prefers-color-scheme: dark) { button { color: #111828; } }
.home { margin-top: .5rem; font-size: .9rem; }
.home a { color: var(--accent); }
`;

function layout({ heading, sentence, form = "", status = 200 }) {
  const body = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="referrer" content="no-referrer">
<title>${heading} — Nuhk</title>
<style>${STYLE}</style>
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
