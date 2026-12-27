# Email Fetcher

Crawls a URL and its same-site child pages, collects every email address it
finds, and downloads the result as a `.txt` file.

## Run

```bash
npm install          # also downloads Chromium for Puppeteer
npm start            # starts the API on http://localhost:9000
```

Then open `index.html` in a browser, enter a URL, and click **Search**. The
results file downloads automatically.

## How it's bounded

The crawl can never run forever. Per request it stops at whichever comes first:

| Limit        | Default | Max |
|--------------|---------|-----|
| Pages        | 80      | 300 |
| Link depth   | 2       | 4   |
| Time budget  | 120s    | —   |
| Per page     | 20s     | —   |

Pages/depth are adjustable from the UI; all values are clamped server-side.

## What it extracts

Visible page text, `mailto:` links, Cloudflare-obfuscated addresses
(`data-cfemail`), and simple `name (at) site (dot) com` obfuscation. Asset
filenames like `logo@2x.png` are filtered out.

## Crawl engines

Set with the `CRAWLER_MODE` environment variable:

| Mode      | Needs Chromium? | Runs JavaScript? | Use when |
|-----------|-----------------|------------------|----------|
| `auto`    | optional        | if available     | default — tries browser, falls back to light |
| `light`   | **no**          | no               | **shared cPanel** / any host without Chromium |
| `browser` | yes             | yes              | JS-heavy sites on a VPS/container |

The `light` engine uses only `axios` + `cheerio`, so it installs and runs on
shared hosting with no system libraries.

## Deploy to cPanel (shared hosting)

Shared cPanel can't run Chromium, so run the light engine:

1. Upload the project (omit `node_modules`).
2. cPanel → **Setup Node.js App**: startup file `index.js`, Node 18+.
3. Add environment variable `CRAWLER_MODE=light`.
4. **Run NPM Install**, then **Start**. cPanel sets `PORT` automatically.

Open the app's URL — the frontend is served by the app itself.

## Deploy with Docker (VPS / container host, full browser engine)

```bash
docker build -t email-fetcher .
docker run -p 9000:9000 email-fetcher
```

## Limits

Login-walled sites (Facebook, LinkedIn, Instagram) return little or nothing:
their content requires authentication, they actively block automated access,
and public emails are rarely present. Scraping them may also violate their
terms of service. The `light` engine additionally skips JavaScript-rendered
content, so for single-page apps prefer `browser` mode on a host that supports
Chromium.
