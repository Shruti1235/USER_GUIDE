const zlib = require("zlib");
const { XMLParser } = require("fast-xml-parser");

const MAX_RECURSION_DEPTH = 4;
const MAX_SITEMAP_BYTES = 50 * 1024 * 1024;
const MAX_TOTAL_URLS = 250000;

const parser = new XMLParser({
    ignoreAttributes: false,
    trimValues: true
});

function toArray(value) {
    if (!value) return [];
    return Array.isArray(value) ? value : [value];
}

function decodeXmlBuffer(buffer, url) {
    if (buffer.length > MAX_SITEMAP_BYTES) {
        throw new Error(`Sitemap exceeds 50MB limit: ${url}`);
    }
    const isGzip =
        url.toLowerCase().endsWith(".gz") ||
        (buffer.length >= 2 && buffer[0] === 0x1f && buffer[1] === 0x8b);
    const raw = isGzip ? zlib.gunzipSync(buffer) : buffer;
    return raw.toString("utf8");
}

async function fetchXmlText(url, requestContext) {
    if (requestContext) {
        const response = await requestContext.get(url, { timeout: 60000 });
        if (!response.ok()) {
            throw new Error(`HTTP ${response.status()} fetching ${url}`);
        }
        const buffer = await response.body();
        return decodeXmlBuffer(buffer, url);
    }

    const response = await fetch(url, {
        headers: { "User-Agent": "GovCon360-Crawler/1.0" },
        signal: AbortSignal.timeout(60000)
    });
    if (!response.ok) {
        throw new Error(`HTTP ${response.status} fetching ${url}`);
    }
    const arrayBuffer = await response.arrayBuffer();
    return decodeXmlBuffer(Buffer.from(arrayBuffer), url);
}

function mapToTargetOrigin(rawUrl, allowedOrigins, targetOrigin) {
    try {
        const parsed = new URL(rawUrl);
        if (!allowedOrigins.has(parsed.origin)) {
            return null;
        }
        if (targetOrigin && parsed.origin !== targetOrigin) {
            const target = new URL(targetOrigin);
            parsed.protocol = target.protocol;
            parsed.host = target.host;
        }
        return parsed.href;
    } catch {
        return null;
    }
}

async function fetchAllSitemapEntries(sitemapIndexUrl, {
    allowedOrigins = null,
    targetOrigin = null,
    requestContext = null,
    delayMs = 200,
    depth = 0,
    visitedSitemaps = new Set(),
    collected = []
} = {}) {
    if (!sitemapIndexUrl || visitedSitemaps.has(sitemapIndexUrl)) {
        return collected;
    }
    if (depth > MAX_RECURSION_DEPTH) {
        throw new Error(`Sitemap nesting exceeded max depth (${MAX_RECURSION_DEPTH}) at ${sitemapIndexUrl}`);
    }
    if (collected.length >= MAX_TOTAL_URLS) {
        return collected;
    }

    const parsedSitemapUrl = new URL(sitemapIndexUrl);
    const originsSet = allowedOrigins instanceof Set
        ? allowedOrigins
        : new Set([parsedSitemapUrl.origin, ...(allowedOrigins || [])]);
    originsSet.add(parsedSitemapUrl.origin);

    if (!originsSet.has(parsedSitemapUrl.origin)) {
        console.warn(`Skipping external sitemap URL: ${sitemapIndexUrl}`);
        return collected;
    }

    visitedSitemaps.add(sitemapIndexUrl);

    const xmlText = await fetchXmlText(sitemapIndexUrl, requestContext);
    const parsed = parser.parse(xmlText);

    if (parsed?.sitemapindex?.sitemap) {
        const childSitemaps = toArray(parsed.sitemapindex.sitemap)
            .map(entry => ({
                loc: typeof entry === "string" ? entry : entry?.loc,
                lastmod: typeof entry === "object" ? entry?.lastmod || null : null
            }))
            .filter(entry => entry.loc);

        for (const child of childSitemaps) {
            if (collected.length >= MAX_TOTAL_URLS) break;
            if (delayMs > 0) {
                await new Promise(resolve => setTimeout(resolve, delayMs));
            }
            const beforeCount = collected.length;
            await fetchAllSitemapEntries(child.loc, {
                allowedOrigins: originsSet,
                targetOrigin,
                requestContext,
                delayMs,
                depth: depth + 1,
                visitedSitemaps,
                collected
            });
            if (child.lastmod) {
                for (let i = beforeCount; i < collected.length; i++) {
                    if (!collected[i].lastmod) {
                        collected[i].lastmod = child.lastmod;
                    }
                }
            }
        }
    }

    if (parsed?.urlset?.url) {
        const urls = toArray(parsed.urlset.url);
        for (const entry of urls) {
            if (collected.length >= MAX_TOTAL_URLS) break;
            const loc = typeof entry === "string" ? entry : entry?.loc;
            if (!loc) continue;
            const mappedUrl = mapToTargetOrigin(loc, originsSet, targetOrigin);
            if (!mappedUrl) continue;

            collected.push({
                url: mappedUrl,
                lastmod: typeof entry === "object" ? entry?.lastmod || null : null,
                sourceSitemap: sitemapIndexUrl
            });
        }
    }

    if (depth === 0 && collected.length === 0) {
        throw new Error(`Sitemap returned 0 valid URLs from ${sitemapIndexUrl}`);
    }

    return collected;
}

module.exports = {
    fetchAllSitemapEntries
};