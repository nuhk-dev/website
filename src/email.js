// Every message Nuhk sends shares the same footer, so later emails (launch,
// releases) can reuse it. No images and no tracking of any kind. Every inline
// style comes from the style guide's email styles (nuhk-dev/style).

import { emailStyle } from "@nuhk-dev/style/email";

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
      '<p style="' +
      emailStyle("footer") +
      '">' +
      "--<br>" +
      'Nuhk: your spook, working for you. <a href="' +
      escapeHtml(SITE) +
      '" style="' +
      emailStyle("link") +
      '">' +
      escapeHtml(SITE) +
      "</a><br>" +
      "Remove your address from the list: " +
      '<a href="' +
      escapeHtml(url) +
      '" style="' +
      emailStyle("link") +
      '">' +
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
    '<!doctype html><html lang="en"><body style="' +
    emailStyle("body") +
    '">' +
    '<div style="' +
    emailStyle("container") +
    '">' +
    '<p style="' +
    emailStyle("text") +
    '">Someone, hopefully you, asked to be told when Nuhk launches.</p>' +
    '<p style="' +
    emailStyle("text") +
    '">Confirm your address: <a href="' +
    escapeHtml(url) +
    '" style="' +
    emailStyle("link") +
    '">' +
    escapeHtml(url) +
    "</a></p>" +
    '<p style="' +
    emailStyle("text") +
    '">If this wasn\'t you, ignore this email. We delete addresses that aren\'t confirmed within 7 days.</p>' +
    shared.html +
    "</div></body></html>";

  return {
    subject: "Confirm your email for Nuhk",
    text,
    html,
  };
}
