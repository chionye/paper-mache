/** @format */

const { Cluster } = require("puppeteer-cluster");
const { extractEmails } = require("./emailExtractor");

const DEFAULTS = {
  maxPages: 80, // hard cap on pages fetched
  maxDepth: 2, // how many link-hops from the start URL
  sameOriginOnly: true, // only follow links on the same host
  pageTimeout: 20000, // per-page navigation timeout (ms)
  timeBudget: 120000, // overall wall-clock budget (ms)
  maxConcurrency: 5,
  blockAssets: true, // skip images/fonts/media for speed
};

const SKIP_EXT = /\.(pdf|zip|rar|gz|jpg|jpeg|png|gif|svg|webp|mp4|mp3|avi|mov|css|js|ico|woff2?|ttf)(\?|#|$)/i;

/** Normalise a URL for the visited-set (drop hash, trailing slash). */
function normalize(url) {
  try {
    const u = new URL(url);
    u.hash = "";
    let s = u.toString();
    return s.endsWith("/") ? s.slice(0, -1) : s;
  } catch {
    return null;
  }
}

/**
 * Crawl a site starting at `startUrl`, following same-site links, and collect
 * every email address found. Strictly bounded by page count, depth and time so
 * it can never run forever.
 *
 * @returns {Promise<{emails: string[], pagesVisited: number, stoppedBy: string}>}
 */
async function crawl(startUrl, opts = {}) {
  const cfg = { ...DEFAULTS, ...opts };
  const start = normalize(startUrl);
  if (!start) throw new Error(`Invalid URL: ${startUrl}`);
  const origin = new URL(start).origin;

  const emails = new Set();
  const visited = new Set();
  const deadline = Date.now() + cfg.timeBudget;
  let pagesVisited = 0;
  let stoppedBy = "completed";

  const cluster = await Cluster.launch({
    concurrency: Cluster.CONCURRENCY_CONTEXT,
    maxConcurrency: cfg.maxConcurrency,
    timeout: cfg.pageTimeout + 10000,
    puppeteerOptions: {
      headless: "new",
      args: [
        "--no-sandbox",
        "--disable-setuid-sandbox",
        "--disable-dev-shm-usage", // use /tmp instead of tiny /dev/shm (Docker)
      ],
    },
  });

  cluster.on("taskerror", (err, data) => {
    console.log(`Skipped ${data && data.url}: ${err.message}`);
  });

  const budgetLeft = () => Date.now() < deadline;
  const roomLeft = () => pagesVisited < cfg.maxPages;

  await cluster.task(async ({ page, data: { url, depth } }) => {
    if (!budgetLeft()) {
      stoppedBy = "time budget";
      return;
    }
    if (!roomLeft()) {
      stoppedBy = "page limit";
      return;
    }
    pagesVisited++;

    await page.setUserAgent(
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 " +
        "(KHTML, like Gecko) Chrome/120.0 Safari/537.36"
    );
    await page.setExtraHTTPHeaders({ "Accept-Language": "en-US,en;q=0.9" });

    if (cfg.blockAssets) {
      await page.setRequestInterception(true);
      page.on("request", (req) => {
        const type = req.resourceType();
        if (["image", "media", "font", "stylesheet"].includes(type)) req.abort();
        else req.continue();
      });
    }

    await page.goto(url, { waitUntil: "domcontentloaded", timeout: cfg.pageTimeout });
    // Give client-rendered pages a brief moment to populate.
    await page.waitForTimeout(800).catch(() => {});

    const { text, mailtos, cfEmails, links } = await page.evaluate(() => {
      const txt = document.body ? document.body.innerText : "";
      const mailtos = Array.from(document.querySelectorAll('a[href^="mailto:"]')).map(
        (a) => a.getAttribute("href")
      );
      const cfEmails = Array.from(document.querySelectorAll("[data-cfemail]")).map((el) =>
        el.getAttribute("data-cfemail")
      );
      const links = Array.from(document.querySelectorAll("a[href]")).map((a) => a.href);
      return { text: txt, mailtos, cfEmails, links };
    });

    for (const e of extractEmails(text, mailtos, cfEmails)) emails.add(e);

    // Queue child pages for the next depth level.
    if (depth < cfg.maxDepth) {
      for (const raw of links) {
        if (!roomLeft()) break;
        const n = normalize(raw);
        if (!n || visited.has(n)) continue;
        if (cfg.sameOriginOnly && new URL(n).origin !== origin) continue;
        if (SKIP_EXT.test(n)) continue;
        visited.add(n);
        cluster.queue({ url: n, depth: depth + 1 });
      }
    }
  });

  visited.add(start);
  cluster.queue({ url: start, depth: 0 });

  await cluster.idle();
  await cluster.close();

  if (!budgetLeft() && stoppedBy === "completed") stoppedBy = "time budget";
  if (!roomLeft() && stoppedBy === "completed") stoppedBy = "page limit";

  return { emails: [...emails].sort(), pagesVisited, stoppedBy, engine: "browser" };
}

module.exports = { crawl, DEFAULTS };
