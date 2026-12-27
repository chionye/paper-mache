/** @format */

// Conservative email regex: real local part + a domain with a valid-looking TLD.
const EMAIL_RE =
  /[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)+/g;

// Domains ending in these are almost always asset filenames, not emails
// (e.g. "logo@2x.png", "sprite@3x.svg"), so drop them.
const ASSET_EXT =
  /\.(png|jpe?g|gif|webp|svg|bmp|ico|css|js|mp4|webm|woff2?|ttf|eot)$/i;

/**
 * Decode a Cloudflare-obfuscated email (data-cfemail / __cf_email__).
 * Cloudflare XORs each byte with the first byte of the hex string.
 */
function decodeCfEmail(encoded) {
  try {
    const key = parseInt(encoded.substr(0, 2), 16);
    let email = "";
    for (let i = 2; i < encoded.length; i += 2) {
      email += String.fromCharCode(parseInt(encoded.substr(i, 2), 16) ^ key);
    }
    return email;
  } catch {
    return null;
  }
}

/**
 * Turn common obfuscations into real addresses so the regex can catch them:
 *   "name (at) site (dot) com"  ->  "name@site.com"
 * Kept deliberately narrow to avoid inventing false positives.
 */
function deobfuscate(text) {
  return text
    .replace(/\s*[\[(]\s*at\s*[\])]\s*/gi, "@")
    .replace(/\s*[\[(]\s*dot\s*[\])]\s*/gi, ".");
}

// Reserved/placeholder/telemetry domains that show up (especially in JS
// bundles) but are never real contact addresses.
function isNoiseDomain(domain) {
  if (/\.(test|example|invalid|localhost)$/i.test(domain)) return true; // RFC 2606
  if (/^(example|test)\.(com|net|org)$/i.test(domain)) return true;
  if (/^(domain|email|yourdomain|yourcompany|company|mail|name)\.(com|net|org)$/i.test(domain))
    return true;
  if (/(^|\.)sentry\.io$/i.test(domain)) return true; // Sentry DSNs look like key@o1.ingest.sentry.io
  if (/(^|\.)wixpress\.com$/i.test(domain)) return true;
  return false;
}

function isLikelyEmail(email) {
  if (ASSET_EXT.test(email)) return false;
  // Reject absurdly long local parts / obvious noise.
  const [local, domain] = email.split("@");
  if (!local || !domain) return false;
  if (local.length > 64 || email.length > 254) return false;
  // Domain must have at least one dot and a 2+ char TLD made of letters.
  const tld = domain.split(".").pop();
  if (!/^[a-zA-Z]{2,24}$/.test(tld)) return false;
  if (isNoiseDomain(domain)) return false;
  return true;
}

/**
 * Pull every address out of a chunk of page data.
 * @param {string} text        visible page text
 * @param {string[]} mailtos   href values from mailto: links
 * @param {string[]} cfEmails  data-cfemail hex strings
 * @returns {string[]} normalised, unique-ish list (caller may still dedupe)
 */
function extractEmails(text = "", mailtos = [], cfEmails = []) {
  const found = new Set();

  const harvest = (str) => {
    if (!str) return;
    const matches = deobfuscate(str).match(EMAIL_RE);
    if (!matches) return;
    for (const m of matches) {
      const email = m.toLowerCase().replace(/[.,;:]+$/, "");
      if (isLikelyEmail(email)) found.add(email);
    }
  };

  harvest(text);
  for (const href of mailtos) {
    // mailto:name@site.com?subject=... -> name@site.com
    harvest(decodeURIComponent((href || "").replace(/^mailto:/i, "").split("?")[0]));
  }
  for (const enc of cfEmails) {
    harvest(decodeCfEmail(enc));
  }

  return [...found];
}

module.exports = { extractEmails, decodeCfEmail, deobfuscate, isLikelyEmail };
