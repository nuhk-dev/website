# nuhk.dev

The website. Static files in `public/`, plus one small Cloudflare Worker (`src/worker.js`) for the
notify list. No cookies, trackers or outside requests.

Change a file, open a pull request, merge it: the Deploy workflow uploads what changed and checks the live page.
The deploy token can update this one Worker and nothing else.

## The notify list

If you ask to be notified, we store your email address and the UTC date you gave it in a Cloudflare D1
database called `nuhk-notify` (bound to the Worker as `DB`). We use it for one thing: a single email when
Nuhk launches. We don't share it, sell it or add it to any other list.

To export the list, the owner runs:

```
npx wrangler d1 execute nuhk-notify --remote --command "SELECT email, added_at FROM subscribers"
```

Once the launch email has gone out, the whole list is deleted.
