# nuhk.dev

The website. Static files in `public/`, plus one small Cloudflare Worker (`src/worker.js`) for the
notify list. No cookies, trackers or outside requests.

Change a file, open a pull request, merge it: the Deploy workflow uploads what changed and checks the live page.
The deploy token can update this one Worker and nothing else.

## Styles

Every colour, font and size comes from the Nuhk style guide,
[nuhk-dev/style](https://github.com/nuhk-dev/style), a dev dependency in `package.json` at a release tag
(`v0.3.0`):

- `public/style/tokens.css` is the guide's generated `tokens.css`, copied by `npm run style` and committed.
  Don't edit it; a test fails if it differs from the package's file.
- `public/favicon.svg` is the guide's spook favicon (`dist/spook/favicon.svg`), copied by `npm run style` and
  committed. Don't edit it; a test fails if it differs from the package's file. Every page links it with
  `<link rel="icon" type="image/svg+xml" href="/favicon.svg">`, and the CSP's `img-src 'self'` lets it load.
  The hero mark on the home page is drawn in `src/index.html`, because its glint animation is the site's own.
- `public/site.css` (the home page) and `public/pages.css` (the confirm and unsubscribe pages) use only
  `var(--…)` from `tokens.css`. A size that grows with the screen is a `clamp()` between two tokens. The one written-out
  width is the guide's breakpoint `bp-medium` (600px) in `@media`, which can't read `var()`.
  There is no `<style>` element and no `style` attribute, so the CSP allows `style-src 'self'` only.
- The home page's source is `src/index.html`. `npm run style` builds `public/index.html` from it, writing the
  browser-bar `theme-color` tags from the guide's `bg` token (a `<meta>` can't read CSS). Edit `src/index.html`,
  never `public/index.html`; a test fails if the two disagree.
- The email's inline styles come from `emailStyle()` in `@nuhk-dev/style/email`; the Worker build bundles it.
- `npm test` runs `nuhk-style-check src public`, which fails on any raw colour, raw length or inline style.

To take a new version of the guide: run `npm install -D github:nuhk-dev/style#vX.Y.Z` (a plain `npm install`
after editing the tag keeps the old commit in the lock file), then `npm run style`, and commit `package.json`, `package-lock.json`,
`public/style/tokens.css`, `public/favicon.svg` and `public/index.html` together. A value the site needs that the guide doesn't have
is added to the guide first, never here.

## The notify list

If you ask to be notified, we store your email address, the UTC date you signed up, the UTC date you
confirmed, a random token, and the time the last confirmation email was sent, in a Cloudflare D1 database
called `nuhk-notify` (bound to the Worker as `DB`). We use the address for two things: a single email when
Nuhk launches, and future emails when major releases drop. We don't share it, sell it or add it to any other
list.

Signing up sends a confirmation email from `notify@nuhk.dev` through Cloudflare Email Sending. The address
is only added to the list once the link in that email is opened and confirmed. The same token is the
capability in every removal link, and removal happens only through the personalised link at the bottom of
each email: there is no open "type your address to remove it" box. Unconfirmed addresses are deleted
automatically after 7 days by the Worker's scheduled handler.

Two limits keep the form from being used to spam strangers. At most 200 confirmation emails are sent
per UTC day across all addresses; once that cap is reached, sign-ups answer 503 and nothing is stored
or sent until the next day. Each visitor is also limited to 5 sign-up attempts per minute by a
Cloudflare rate-limiting binding (`NOTIFY_LIMIT`), after which the Worker answers 429. The limiter is
keyed on the visitor's connection address in memory only: the Worker never stores or logs it.

Schema changes are applied by hand before deploying:

```
npx wrangler d1 migrations apply nuhk-notify --remote
```

To export the list, the owner runs:

```
npx wrangler d1 execute nuhk-notify --remote --command "SELECT email, added_at, confirmed_at FROM subscribers"
```
