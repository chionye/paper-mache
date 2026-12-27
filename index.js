/** @format */

const path = require("path");
const express = require("express");
const cors = require("cors");
const { crawl } = require("./crawler");
const { crawlLight } = require("./lightCrawler");

const app = express();
const PORT = process.env.PORT || 9000;

// Which engine to use:
//   browser - Puppeteer/Chromium (renders JS; needs Chromium installed)
//   light   - axios + cheerio (no system deps; runs on shared cPanel)
//   auto    - try browser, fall back to light if Chromium can't launch
const CRAWLER_MODE = (process.env.CRAWLER_MODE || "auto").toLowerCase();

async function runCrawl(url, options) {
  if (CRAWLER_MODE === "light") return crawlLight(url, options);
  if (CRAWLER_MODE === "browser") return crawl(url, options);
  // auto
  try {
    return await crawl(url, options);
  } catch (err) {
    console.warn(`Browser engine unavailable (${err.message}); using light engine.`);
    return crawlLight(url, options);
  }
}

app.use(cors());
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Serve the frontend from the same server, so the deployed app works at any
// host/port with no hardcoded URLs.
app.use("/assets", express.static(path.join(__dirname, "assets")));
app.get("/", (req, res) => res.sendFile(path.join(__dirname, "index.html")));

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
