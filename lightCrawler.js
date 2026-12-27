/** @format */

// Chromium-free crawler: plain HTTP + HTML parsing. Needs no system libraries,
// so it runs on shared hosting (cPanel "Setup Node.js App") where Puppeteer
// cannot. It does NOT execute JavaScript, so client-rendered sites yield less.

const axios = require("axios");
const cheerio = require("cheerio");
const { extractEmails } = require("./emailExtractor");

const DEFAULTS = {
  maxPages: 80,
  maxDepth: 2,
  sameOriginOnly: true,
  pageTimeout: 15000, // per-request timeout (ms)
  timeBudget: 120000, // overall wall-clock budget (ms)
  concurrency: 5,
  maxBytes: 3 * 1024 * 1024, // skip pages larger than this
  scanScripts: true, // also scan same-origin JS bundles for email literals
  maxScripts: 15, // cap total bundles fetched per crawl
  maxScriptBytes: 3 * 1024 * 1024,
};

const SKIP_EXT =
  /\.(pdf|zip|rar|gz|jpe?g|png|gif|svg|webp|mp4|mp3|avi|mov|css|js|ico|woff2?|ttf)(\?|#|$)/i;

const UA =
  "Mozilla/5.0 (compatible; EmailFetcher/1.0; +https://example.com/bot) " +
  "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36";

function normalize(url) {
  try {
    const u = new URL(url);
    u.hash = "";
    const s = u.toString();
    return s.endsWith("/") ? s.slice(0, -1) : s;
  } catch {
    return null;
  }
}

// Fetch any text resource with a hard abort at pageTimeout, so a stuck
// connection can never block a worker (axios's own timeout is a backup).
async function fetchRaw(url, cfg, maxBytes) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), cfg.pageTimeout);
  try {
    const res = await axios.get(url, {
      timeout: cfg.pageTimeout,
      maxContentLength: maxBytes,
      maxRedirects: 5,
      responseType: "text",
      signal: controller.signal,
      headers: { "User-Agent": UA, "Accept-Language": "en-US,en;q=0.9" },
      // Resolve (don't throw) on 4xx so one bad page doesn't abort the crawl.
      validateStatus: (s) => s >= 200 && s < 400,
    });
    return {
      ctype: String(res.headers["content-type"] || ""),
      data: typeof res.data === "string" ? res.data : String(res.data),
    };
  } finally {
    clearTimeout(timer);
  }
}

function parse(html, pageUrl, origin, cfg) {
  const $ = cheerio.load(html);

  // Same-origin script bundles — collected before we strip <script> tags.
  const scripts = [];
  $("script[src]").each((_, el) => {
    const src = $(el).attr("src");
    if (!src) return;
    try {
      const abs = normalize(new URL(src, pageUrl).toString());
      if (abs) scripts.push(abs);
    } catch {
      /* ignore bad src */
    }
  });

  $("script, style, noscript, template").remove();

  const text = $("body").text() || "";
  const mailtos = [];
  const links = [];

  $("a[href]").each((_, el) => {
    const href = $(el).attr("href");
    if (!href) return;
    if (/^mailto:/i.test(href)) {
      mailtos.push(href);
      return;
    }
    try {
      const abs = normalize(new URL(href, pageUrl).toString());
      if (abs) links.push(abs);
    } catch {
      /* ignore bad hrefs */
    }
  });

  const cfEmails = [];
  $("[data-cfemail]").each((_, el) => {
    const v = $(el).attr("data-cfemail");
    if (v) cfEmails.push(v);
  });

  return { emails: extractEmails(text, mailtos, cfEmails), links, scripts };
}

/**
 * Same signature and return shape as crawler.crawl().
 * @returns {Promise<{emails: string[], pagesVisited: number, stoppedBy: string, engine: string}>}
 */
async function crawlLight(startUrl, opts = {}) {
  const cfg = { ...DEFAULTS, ...opts };
  const start = normalize(startUrl);
  if (!start) throw new Error(`Invalid URL: ${startUrl}`);
  const origin = new URL(start).origin;

  const emails = new Set();
  const visited = new Set([start]);
  const scannedScripts = new Set(); // JS bundles already fetched (deduped)
  const deadline = Date.now() + cfg.timeBudget;
  let pagesVisited = 0;
  let stoppedBy = "completed";

  // BFS one depth level at a time, with a bounded concurrency pool per level.
  let frontier = [start];
  for (let depth = 0; depth <= cfg.maxDepth && frontier.length; depth++) {
    const nextFrontier = [];
    let cursor = 0;

    const worker = async () => {
      while (cursor < frontier.length) {
        if (Date.now() >= deadline) {
          stoppedBy = "time budget";
          return;
        }
        if (pagesVisited >= cfg.maxPages) {
          stoppedBy = "page limit";
          return;
        }
        const url = frontier[cursor++];
        pagesVisited++;
        try {
          const page = await fetchRaw(url, cfg, cfg.maxBytes);
          if (!page.ctype.includes("html")) continue; // only parse HTML pages
          const { emails: found, links, scripts } = parse(page.data, url, origin, cfg);
          for (const e of found) emails.add(e);

          // Scan same-origin JS bundles — SPAs (React/Vue/etc.) often render
          // emails only via JavaScript, but leave the literals in the bundle.
          if (cfg.scanScripts) {
            for (const s of scripts) {
              if (scannedScripts.size >= cfg.maxScripts || Date.now() >= deadline) break;
              if (scannedScripts.has(s)) continue;
              if (cfg.sameOriginOnly && new URL(s).origin !== origin) continue;
              scannedScripts.add(s);
              try {
                const js = await fetchRaw(s, cfg, cfg.maxScriptBytes);
                for (const e of extractEmails(js.data)) emails.add(e);
              } catch (e) {
                console.log(`Skipped script ${s}: ${e.message}`);
              }
            }
          }

          if (depth < cfg.maxDepth) {
            for (const link of links) {
              if (visited.has(link)) continue;
              if (cfg.sameOriginOnly && new URL(link).origin !== origin) continue;
              if (SKIP_EXT.test(link)) continue;
              visited.add(link);
              nextFrontier.push(link);
            }
          }
        } catch (err) {
          console.log(`Skipped ${url}: ${err.message}`);
        }
      }
    };

    const pool = Array.from({ length: Math.min(cfg.concurrency, frontier.length) }, worker);
    await Promise.all(pool);

    if (stoppedBy !== "completed") break;
    frontier = nextFrontier;
  }

  return { emails: [...emails].sort(), pagesVisited, stoppedBy, engine: "light" };
}

module.exports = { crawlLight, DEFAULTS };
