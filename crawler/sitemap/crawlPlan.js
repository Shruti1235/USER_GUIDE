const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const {
    normalizeUrl,
    isDownloadUrl,
    isLogoutLink
} = require("../common/urlManager");

const HOOK_LOGIC_FILES = {
    public: [
        "crawler/sites/public/crawlHooks.js",
        "crawler/sites/public/awardsWorkflow.js",
        "crawler/sites/public/peopleWorkflow.js",
        "crawler/sites/public/clausesWorkflow.js",
        "crawler/sites/public/compareClausesWorkflow.js",
        "crawler/sites/public/dataDetailWorkflow.js"
    ],
    client: [
        "crawler/sites/client/crawlHooks.js",
        "crawler/sites/client/dataDetailWorkflow.js",
        "crawler/sites/client/myWorkspaceWorkflow.js",
        "crawler/sites/client/profileWorkflow.js"
    ],
    admin: [
        "crawler/sites/admin/crawlHooks.js",
        "crawler/sites/admin/adminPagesWorkflow.js"
    ]
};

function computeSiteLogicHash(siteId) {
    const hash = crypto.createHash("sha256");
    const files = [
        "crawler/common/crawlerEngine.js",
        "crawler/common/dataExtractor.js",
        ...(HOOK_LOGIC_FILES[siteId] || [])
    ];
    for (const relPath of files) {
        const absPath = path.resolve(process.cwd(), relPath);
        if (fs.existsSync(absPath)) {
            hash.update(relPath);
            hash.update(fs.readFileSync(absPath));
        }
    }
    return hash.digest("hex").slice(0, 16);
}

function parseOnlyFilter(onlyArg, site, crawlerConfig) {
    if (!onlyArg || !Array.isArray(onlyArg) || onlyArg.length === 0) {
        return null;
    }
    const set = new Set();
    for (const raw of onlyArg) {
        const trimmed = String(raw || "").trim();
        if (!trimmed) continue;
        const candidate = trimmed.startsWith("http")
            ? trimmed
            : new URL(trimmed.startsWith("/") ? trimmed : `/${trimmed}`, site.parsedStartUrl.origin).href;
        const normalized = normalizeUrl(candidate, site, crawlerConfig);
        if (normalized) {
            set.add(normalized);
        }
    }
    return set;
}

function hasSavedOutput(outputRoot, siteId, folderName) {
    if (!folderName) return false;
    if (folderName === "__workflow__") return true;
    const folderPath = path.join(outputRoot, siteId, "pages", folderName);
    return fs.existsSync(folderPath);
}

function isPeriodicFullRefreshDue(state, periodicFullRefreshDays) {
    if (!periodicFullRefreshDays || periodicFullRefreshDays <= 0) {
        return false;
    }
    if (!state.lastFullCrawlAt) {
        return false;
    }
    const lastFullMs = Date.parse(state.lastFullCrawlAt);
    if (!Number.isFinite(lastFullMs)) {
        return false;
    }
    const elapsedDays = (Date.now() - lastFullMs) / (1000 * 60 * 60 * 24);
    return elapsedDays >= periodicFullRefreshDays;
}

function buildCrawlPlan({
    site,
    crawlerConfig,
    outputRoot,
    sitemapEntries,
    state,
    siteHooks = {},
    cliOptions = {}
}) {
    const incConfig = crawlerConfig.incremental || {};
    const currentLogicHash = computeSiteLogicHash(site.id);
    const periodicFullDays =
        incConfig.periodicFullRefreshDays ?? incConfig.fullCrawlEveryDays;
    const periodicFullDue = isPeriodicFullRefreshDue(
        state,
        periodicFullDays
    );
    // Logic-change re-crawl follows config.json: it stays OFF when either
    // autoVersionBySiteCode or recrawlOnLogicChange is set to false.
    const logicRecrawlEnabled =
        incConfig.recrawlOnLogicChange !== false &&
        incConfig.autoVersionBySiteCode !== false;
    const onlySet = parseOnlyFilter(cliOptions.only, site, crawlerConfig);

    const loginUrl = site.loginUrl
        ? normalizeUrl(site.loginUrl, site, crawlerConfig)
        : null;

    const eligibleMap = new Map();
    for (const entry of sitemapEntries) {
        const rawUrl = typeof entry === "string" ? entry : (entry.url || entry.loc);
        const normalized = normalizeUrl(rawUrl, site, crawlerConfig);
        if (!normalized) continue;
        if (isDownloadUrl(normalized)) continue;
        if (isLogoutLink({ href: normalized, text: "" })) continue;
        if (loginUrl && normalized === loginUrl) continue;

        if (onlySet && !onlySet.has(normalized)) {
            continue;
        }

        if (
            siteHooks.shouldCrawlUrl &&
            !siteHooks.shouldCrawlUrl(normalized, { site, fromUrl: site.crawlStartUrl })
        ) {
            continue;
        }

        const existing = eligibleMap.get(normalized);
        if (!existing || (entry.lastmod && (!existing.lastmod || entry.lastmod > existing.lastmod))) {
            eligibleMap.set(normalized, {
                url: normalized,
                lastmod: entry.lastmod || null
            });
        }
    }

    if (onlySet) {
        for (const targetUrl of onlySet) {
            if (!eligibleMap.has(targetUrl)) {
                eligibleMap.set(targetUrl, { url: targetUrl, lastmod: null });
            }
        }
    }

    const urlsToCrawl = [];
    const skippedUrls = [];
    const reasons = {};
    const verifyOnlyUrls = new Set();

    for (const [url, entry] of eligibleMap.entries()) {
        const record = state.urls[url];

        if (cliOptions.full) {
            urlsToCrawl.push(url);
            reasons[url] = "forced full crawl (--full)";
            continue;
        }
        if (periodicFullDue) {
            urlsToCrawl.push(url);
            reasons[url] = `periodic full refresh (${periodicFullDays}d elapsed)`;
            continue;
        }
        if (cliOptions.force) {
            urlsToCrawl.push(url);
            reasons[url] = "forced re-crawl (--force)";
            continue;
        }
        if (!record) {
            urlsToCrawl.push(url);
            reasons[url] = "new URL in sitemap";
            continue;
        }
        if (record.status !== "ok") {
            urlsToCrawl.push(url);
            reasons[url] = `previous crawl status: ${record.status || "incomplete"}`;
            continue;
        }
        const effectiveFolderName =
            record.folderName ||
            (record.redirectedTo ? state.urls[record.redirectedTo]?.folderName : null);
        if (!hasSavedOutput(outputRoot, site.id, effectiveFolderName)) {
            urlsToCrawl.push(url);
            reasons[url] = "output folder missing on disk";
            continue;
        }
        if (
            logicRecrawlEnabled &&
            record.logicVersion &&
            record.logicVersion !== currentLogicHash
        ) {
            urlsToCrawl.push(url);
            reasons[url] = "crawler extraction/workflow logic updated";
            continue;
        }
        if (entry.lastmod && record.lastmod !== entry.lastmod) {
            urlsToCrawl.push(url);
            reasons[url] = `lastmod changed (${record.lastmod || "none"} -> ${entry.lastmod})`;
            continue;
        }

        skippedUrls.push(url);
        reasons[url] = "unchanged";
    }

    if (!onlySet && !cliOptions.full) {
        for (const [savedUrl, record] of Object.entries(state.urls || {})) {
            if (
                record?.source === "discovered" &&
                !eligibleMap.has(savedUrl) &&
                !urlsToCrawl.includes(savedUrl)
            ) {
                if (
                    siteHooks.shouldCrawlUrl &&
                    !siteHooks.shouldCrawlUrl(savedUrl, { site, fromUrl: site.crawlStartUrl })
                ) {
                    continue;
                }
                const effectiveFolderName =
                    record.folderName ||
                    (record.redirectedTo ? state.urls[record.redirectedTo]?.folderName : null);

                if (cliOptions.force) {
                    urlsToCrawl.push(savedUrl);
                    reasons[savedUrl] = "forced re-crawl (discovered URL)";
                } else if (record.status !== "ok") {
                    urlsToCrawl.push(savedUrl);
                    reasons[savedUrl] = `previous crawl status: ${record.status || "incomplete"}`;
                } else if (!hasSavedOutput(outputRoot, site.id, effectiveFolderName)) {
                    urlsToCrawl.push(savedUrl);
                    reasons[savedUrl] = "output folder missing on disk (discovered URL)";
                } else if (
                    logicRecrawlEnabled &&
                    record.logicVersion &&
                    record.logicVersion !== currentLogicHash
                ) {
                    urlsToCrawl.push(savedUrl);
                    reasons[savedUrl] = "crawler extraction/workflow logic updated (discovered URL)";
                } else {
                    skippedUrls.push(savedUrl);
                    reasons[savedUrl] = "unchanged (discovered URL)";
                }
            }
        }
    }

    return {
        eligibleMap,
        urlsToCrawl,
        skippedUrls,
        reasons,
        verifyOnlyUrls,
        currentLogicHash,
        logicRecrawlEnabled,
        periodicFullDue
    };
}

module.exports = {
    buildCrawlPlan,
    computeSiteLogicHash
};