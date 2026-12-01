# nuhk.dev

The website. Static files in `public/`, plus one small Cloudflare Worker (`src/worker.js`) for the
notify list. No cookies, trackers or outside requests.

Change a file, open a pull request, merge it: the Deploy workflow uploads what changed and checks the live page.
The deploy token can update this one Worker and nothing else.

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

Schema changes are applied by hand before deploying:

```
npx wrangler d1 migrations apply nuhk-notify --remote
```

To export the list, the owner runs:

```
npx wrangler d1 execute nuhk-notify --remote --command "SELECT email, added_at, confirmed_at FROM subscribers"
```
