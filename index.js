/** @format */

// Node < 20 has no global `File`, which some dependencies reference directly
// (causing "File is not defined"). Polyfill it from Blob (present since Node 18)
// before anything else loads. Harmless on Node 20+ where File already exists.
if (typeof globalThis.File === "undefined") {
  const { Blob } = require("buffer");
  globalThis.File = class File extends Blob {
    constructor(bits, name, options = {}) {
      super(bits, options);
      this.name = String(name);
      this.lastModified = options.lastModified ?? Date.now();
    }
    get [Symbol.toStringTag]() {
      return "File";
    }
  };
}

const path = require("path");
const express = require("express");
const cors = require("cors");

const app = express();
const PORT = process.env.PORT || 9000;

// Which engine to use:
//   browser - Puppeteer/Chromium (renders JS; needs Chromium installed)
//   light   - axios + cheerio (no system deps; runs on shared cPanel)
//   auto    - try browser, fall back to light if Chromium can't launch
const CRAWLER_MODE = (process.env.CRAWLER_MODE || "auto").toLowerCase();

// Crawlers are loaded lazily so a missing/incompletely-installed Puppeteer
// (common on shared cPanel, where Chromium can't download) never crashes the
// app at startup. The light engine has no such dependency.
async function runCrawl(url, options) {
  if (CRAWLER_MODE === "light") {
    return require("./lightCrawler").crawlLight(url, options);
  }
  if (CRAWLER_MODE === "browser") {
    return require("./crawler").crawl(url, options);
  }
  // auto: try browser; fall back to light if Puppeteer is missing or can't launch.
  try {
    return await require("./crawler").crawl(url, options);
  } catch (err) {
    console.warn(`Browser engine unavailable (${err.message}); using light engine.`);
    return require("./lightCrawler").crawlLight(url, options);
  }
}

app.use(cors());
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Serve the frontend from the same server, so the deployed app works at any
// host/port with no hardcoded URLs.
app.use("/assets", express.static(path.join(__dirname, "assets")));
app.get("/", (req, res) => res.sendFile(path.join(__dirname, "index.html")));

// Health check — proves the Node process is actually running (static files are
// served by Apache, so a styled page alone doesn't confirm the app is up).
app.get("/health", (req, res) => res.json({ ok: true, mode: CRAWLER_MODE }));

app.post("/scrape", async (req, res) => {
  const target = (req.body.url || "").trim();

  // Validate up front so a bad URL fails fast instead of hanging.
  let hostname;
  try {
    const u = new URL(/^https?:\/\//i.test(target) ? target : `https://${target}`);
    hostname = u.hostname;
  } catch {
    return res.status(400).json({ error: "Please enter a valid URL (e.g. https://example.com)." });
  }

  const normalizedUrl = /^https?:\/\//i.test(target) ? target : `https://${target}`;

  // Let the client tune the crawl, but clamp everything to safe ceilings so a
  // request can never run away.
  const maxPages = Math.min(Math.max(parseInt(req.body.maxPages, 10) || 80, 1), 300);
  const maxDepth = Math.min(Math.max(parseInt(req.body.maxDepth, 10) || 2, 0), 4);

  try {
    const { emails, pagesVisited, stoppedBy, engine } = await runCrawl(normalizedUrl, {
      maxPages,
      maxDepth,
    });

    const header = [
      `# Emails scraped from ${normalizedUrl}`,
      `# Pages visited: ${pagesVisited} | Emails found: ${emails.length} | Finished: ${stoppedBy}`,
      `# Generated: ${new Date().toISOString()}`,
      "",
    ].join("\n");
    const body = emails.join("\n") + (emails.length ? "\n" : "");

    const filename = `${hostname.replace(/[^a-z0-9.-]/gi, "_")}-emails.txt`;
    res.setHeader("Content-Type", "text/plain; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
    res.setHeader("X-Email-Count", String(emails.length));
    res.setHeader("X-Pages-Visited", String(pagesVisited));
    res.setHeader("X-Stopped-By", stoppedBy);
    res.setHeader("X-Engine", engine || CRAWLER_MODE);
    return res.send(header + body);
  } catch (err) {
    console.error("Scrape failed:", err);
    return res.status(500).json({ error: `Scrape failed: ${err.message}` });
  }
});

app.listen(PORT, () => console.log(`Email fetcher listening on http://localhost:${PORT}`));
