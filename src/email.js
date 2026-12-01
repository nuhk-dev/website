// Every message Nuhk sends shares the same footer, so later emails (launch,
// releases) can reuse it. No images and no tracking of any kind.

const SITE = "https://nuhk.dev";

export function confirmUrl(token) {
  return `${SITE}/confirm?t=${token}`;
}

export function unsubscribeUrl(token) {
  return `${SITE}/unsubscribe?t=${token}`;
}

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

// The removal line that every email carries.
export function footer({ token }) {
  const url = unsubscribeUrl(token);
  return {
    text: [
      "--",
      `Nuhk: your spook, working for you. ${SITE}`,
      `Remove your address from the list: ${url}`,
    ].join("\n"),
    html:
      '<p style="margin:0;color:#56627c;font-size:14px;line-height:1.5;">' +
      "--<br>" +
      'Nuhk: your spook, working for you. <a href="' +
      escapeHtml(SITE) +
      '" style="color:#3853b8;">' +
      escapeHtml(SITE) +
      "</a><br>" +
      "Remove your address from the list: " +
      '<a href="' +
      escapeHtml(url) +
      '" style="color:#3853b8;">' +
      escapeHtml(url) +
      "</a>" +
      "</p>",
  };
}

export function confirmationEmail({ token }) {
  const url = confirmUrl(token);
  const shared = footer({ token });

  const text = [
    "Someone, hopefully you, asked to be told when Nuhk launches.",
    "",
    `Confirm your address: ${url}`,
    "",
    "If this wasn't you, ignore this email. We delete addresses that aren't confirmed within 7 days.",
    "",
    shared.text,
  ].join("\n");

  const html =
    '<!doctype html><html lang="en"><body style="margin:0;padding:24px;background:#eef1f6;color:#18223a;font-family:\'Figtree\',\'Avenir Next\',system-ui,sans-serif;font-size:16px;line-height:1.45;">' +
    '<div style="max-width:520px;margin:0 auto;background:#fbfcfe;border:1px solid #cbd3e1;border-radius:12px;padding:24px;">' +
    '<p style="margin:0 0 16px;">Someone, hopefully you, asked to be told when Nuhk launches.</p>' +
    '<p style="margin:0 0 16px;">Confirm your address: <a href="' +
    escapeHtml(url) +
    '" style="color:#3853b8;">' +
    escapeHtml(url) +
    "</a></p>" +
    '<p style="margin:0 0 24px;">If this wasn\'t you, ignore this email. We delete addresses that aren\'t confirmed within 7 days.</p>' +
    shared.html +
    "</div></body></html>";

  return {
    subject: "Confirm your email for Nuhk",
    text,
    html,
  };
}
