# St. Thomas Stage (web)

The Sunday stage app: a Cloudflare Worker with one KV namespace. Stage Binder's **Publish set to web**
command writes to it; the worship team reads it on phones and iPads.

**This folder is the source of truth.** Deploy only from here. A deploy from
any other copy drops files the app needs (the service worker, the PDF reader).

## Layout

| Path | What it is |
|---|---|
| `src/index.ts` | The Worker: set API, published assets, app shell, headers |
| `src/sw.js` | Service worker source (stamped into `public/sw.js` by the build) |
| `src/markdown.js` | Markdown + sanitizer bundle source |
| `public/index.html` | The whole app: markup, styles, logic, in one file on purpose |
| `public/pdf-reader.js` | PDF reader (PDF.js), with night pages |
| `public/fonts/` | Self-hosted Cinzel and Montserrat |
| `public/assets/` | Brand images, generated, gitignored |
| `scripts/` | Build steps and the local demo seed |

## Work on it

```bash
npm install
printf 'PUBLISH_TOKEN=dev-local-token\n' > .dev.vars   # once, local only
npm run dev        # builds, then serves http://localhost:8787
npm run seed       # in a second terminal: publishes a synthetic demo set
npm run seed:demo  # or: six services around today, to try the set picker
```

The seed set is public-domain hymns with role labels only, so screenshots of
it are safe to share. It publishes through the real API on localhost and
cannot reach the live site.

`http://localhost:8787` runs the service worker (test offline by stopping the
server). `http://127.0.0.1:8787` does not, which is handy while editing.

## Sets and dates

Each published set lives at its own date: `/2026-11-22` on the site,
`/api/set/2026-11-22` in the API. One set per date.

- **Current** (`/` and `/api/set/current`) is worked out from the dates, not
  from what was published last: the nearest service dated today or later,
  else the most recent past one. "Today" is Pacific time, and a service stays
  current through the end of its day.
- **Publish** is `PUT /api/set/{date}` and writes only that date.
- **Unpublish** is `DELETE /api/set/{date}` (same Bearer token). It removes
  only that date. Published files stay, because another set may link them.
- `GET /api/sets` lists every published set, plus `today` and `current`.

The home screen shows a picker: upcoming services first, then recent ones.
The service worker keeps every upcoming set and its PDFs on the device.

## Staff uploads

A small "Staff" link in the footer turns each row of the order of service into
a drop target (with an "Add file" button for touch screens) and adds "Add
item" at the end. Only for services dated today or later.

- `POST /api/upload` takes one PDF, `.chordpro` or `.md` file (25 MB at most)
  with the staff code in the `X-Staff-Code` header. The code is the Worker
  secret `STAFF_CODE`; it is never in the page or the repo. Five wrong codes
  from one address lock that address out for 15 minutes.
- The file is kept in KV (`upload:{id}`) and laid over its row in every set
  read, marked `pending`, until the Obsidian plugin files it. It is served at
  `/assets/pending-{id}.{ext}` with the same no-script rules as published files.
- `GET /api/inbox`, `GET /api/inbox/{id}` and `DELETE /api/inbox/{id}` (publish
  Bearer token) are for the plugin, which files each upload in the vault,
  rewrites the setlist line, republishes the set, then deletes the upload.
  `GET /api/inbox?scan=1` rebuilds the inbox list from the stored files.

Try it locally: add `STAFF_CODE=1234` to `.dev.vars` (gitignored), run the dev
server, seed, tap Staff. `node ../scripts/inbox-demo.mjs` runs the plugin's
filing pass against a throwaway fixture vault and localhost only.

## Build

`npm run build` runs, in order:

1. `check:tokens`: vendored color tokens still match `~/Projects/st-web/sites/_shared`
2. `build:core`, `build:markdown`, `build:pdf`: the music engine, Markdown bundle, PDF.js files
3. `build:brand`: resized dove images from the shared St. Thomas assets (needs `sips` and `cwebp`)
4. `build:sw`: stamps the service worker with a hash of everything it caches

Commit the regenerated `public/sw.js`, `public/markdown.js`, and
`public/chordpro-core.js` with the change that caused them.

## Test

From the repo root: `npm test`. The Worker has its own suite
(`test/web-worker.test.mjs`); the page tests live in `test/ui.test.ts` and run
the real markup and script.

## Deploy

The site setup (Worker name, address, KV id) is not in git. Once per machine:
`cp wrangler.example.jsonc wrangler.jsonc` and fill in your values.

```bash
npm run deploy     # build, then wrangler deploy
```

Publishing needs the `PUBLISH_TOKEN` secret on the Worker
(`npx wrangler secret put PUBLISH_TOKEN`). The token is never in this repo.
Staff uploads need the `STAFF_CODE` secret (`npx wrangler secret put STAFF_CODE`,
four digits). Until it is set, uploads answer "not switched on".

After a deploy, check: `/sw.js` and `/pdf-reader.js` return 200, `/` carries
`X-Robots-Tag: noindex, nofollow`, and `/device-test` opens.

## How it stays up on bad wifi

- The app opens from the device first (service worker shell cache), then
  checks the network for a newer set.
- The last set is kept twice: in the service worker's data cache and in
  local storage. Its PDFs and images are fetched into the data cache as soon
  as the set loads.
- An app update never clears the data cache, and never reloads the page while
  a chart is on screen.
