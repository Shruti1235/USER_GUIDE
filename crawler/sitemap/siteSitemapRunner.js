const path = require("path");
const { fetchAllSitemapEntries } = require("./sitemapManager");
const { writeSnapshotAndDiff } = require("./snapshotStore");
const {
    acquireSiteLock,
    loadCrawlState,
    saveCrawlState,
    getManualForgotPasswordHash
} = require("./crawlState");
const { buildCrawlPlan } = require("./crawlPlan");
const { rebuildSiteNavigation } = require("../rebuildNavigation");

function initSiteStateContext(site, crawlerConfig, outputConfig, cliOptions = {}) {
    const outputFolder = outputConfig.folder || "output";
    const outputRoot = path.resolve(process.cwd(), outputFolder);
    const incConfig = crawlerConfig.incremental || {};
    const stateDir = incConfig.stateDir || "crawler-state";

    const releaseLock = acquireSiteLock(stateDir, outputFolder, site.id);
    const state = loadCrawlState(stateDir, outputFolder, site.id, outputRoot);
    site.crawlState = state;
    site.cliOptions = cliOptions;
    site.persistCrawlState = () => saveCrawlState(stateDir, outputFolder, site.id, state);
    return { state, releaseLock, outputRoot, outputFolder };
}

async function runWithSitemapSupport({
    page,
    site,
    crawlerConfig,
    outputConfig,
    siteHooks = {},
    cliOptions = {},
    workflowDriven = false,
    runDefaultCrawl
}) {
    const outputFolder = outputConfig.folder || "output";
    const outputRoot = path.resolve(process.cwd(), outputFolder);
    const incConfig = crawlerConfig.incremental || {};
    const sitemapDir = incConfig.sitemapDir || "sitemap";

    const state = site.crawlState;

    if (!site.sitemapUrl || incConfig.enabled === false) {
        await runDefaultCrawl(null);
        if (cliOptions.full && state) {
            state.lastFullCrawlAt = new Date().toISOString();
            site.persistCrawlState?.();
        }
        return;
    }

    let sitemapEntries;
    try {
        console.log(`${site.name}: Fetching sitemap from ${site.sitemapUrl}...`);
        sitemapEntries = await fetchAllSitemapEntries(site.sitemapUrl, {
            allowedOrigins: new Set([
                site.parsedStartUrl.origin,
                new URL(site.sitemapUrl).origin
            ]),
            targetOrigin: site.parsedStartUrl.origin,
            requestContext: page?.request || null
        });
    } catch (error) {
        console.warn(
            `${site.name}: Sitemap fetch failed (${error.message}). ` +
            "Keeping previous state untouched and falling back to default crawl."
        );
        await runDefaultCrawl(null);
        return;
    }

    const snapshotResult = writeSnapshotAndDiff({
        sitemapRootDir: sitemapDir,
        outputFolder,
        siteId: site.id,
        entries: sitemapEntries
    });
    console.log(
        `${site.name}: Sitemap snapshot saved (${snapshotResult.diff.counts.total} URLs | ` +
        `+${snapshotResult.diff.counts.added} added, ` +
        `~${snapshotResult.diff.counts.modified} modified, ` +
        `-${snapshotResult.diff.counts.removed} removed)`
    );

    const plan = buildCrawlPlan({
        site,
        crawlerConfig,
        outputRoot,
        sitemapEntries,
        state,
        siteHooks,
        cliOptions
    });

    console.log(
        `${site.name}: Crawl plan -> ${plan.urlsToCrawl.length} URL(s) to crawl, ` +
        `${plan.skippedUrls.length} unchanged/skipped.`
    );

    if (cliOptions.dryRun) {
        for (const url of plan.urlsToCrawl) {
            console.log(`  [PLAN] ${url} -> ${plan.reasons[url]}`);
        }
        return;
    }

    const isFullMode = Boolean(cliOptions.full || plan.periodicFullDue);
    const incrementalContext = isFullMode
        ? null
        : {
            state,
            onlyMode: Array.isArray(cliOptions.only) && cliOptions.only.length > 0,
            managedSitemapUrls: new Set(plan.eligibleMap.keys()),
            verifyOnlyUrls: plan.verifyOnlyUrls || new Set(),
            urlsToCrawl: plan.urlsToCrawl,
            onPageUnchanged({ requestedUrl, finalUrl }) {
                const targetUrl = finalUrl || requestedUrl;
                if (state.urls[targetUrl]) {
                    state.urls[targetUrl].lastCheckedAt = new Date().toISOString();
                    site.persistCrawlState?.();
                }
            },
            onPageCrawled({
                requestedUrl,
                finalUrl,
                folderName,
                nextPageNumber,
                contentHash,
                etag,
                lastModified
            }) {
                const isInSitemap =
                    plan.eligibleMap.has(finalUrl) ||
                    plan.eligibleMap.has(requestedUrl);
                const entry =
                    plan.eligibleMap.get(finalUrl) ||
                    plan.eligibleMap.get(requestedUrl) ||
                    {};
                const prevFinal = state.urls[finalUrl] || {};
                const prevReq = state.urls[requestedUrl] || {};
                const resolvedFolderName =
                    folderName || prevFinal.folderName || prevReq.folderName || null;

                state.urls[finalUrl] = {
                    source: isInSitemap ? "sitemap" : "discovered",
                    lastmod: entry.lastmod || null,
                    etag: etag || prevFinal.etag || null,
                    lastModifiedHeader: lastModified || prevFinal.lastModifiedHeader || null,
                    contentHash: contentHash || prevFinal.contentHash || null,
                    crawledAt: new Date().toISOString(),
                    lastCheckedAt: new Date().toISOString(),
                    status: "ok",
                    folderName: resolvedFolderName,
                    logicVersion: plan.currentLogicHash
                };
                if (requestedUrl !== finalUrl) {
                    state.urls[requestedUrl] = {
                        ...state.urls[finalUrl],
                        redirectedTo: finalUrl
                    };
                }
                state.nextPageNumber = Math.max(state.nextPageNumber || 1, nextPageNumber);
                site.persistCrawlState?.();
            },
            onPageFailed({ url, message, reservedPageNumber, nextPageNumber }) {
                const entry = plan.eligibleMap.get(url) || {};
                const prev = state.urls[url] || {};
                state.urls[url] = {
                    ...prev,
                    source: prev.source || (plan.eligibleMap.has(url) ? "sitemap" : "discovered"),
                    lastmod: entry.lastmod || prev.lastmod || null,
                    crawledAt: new Date().toISOString(),
                    status: "failed",
                    reservedPageNumber: prev.reservedPageNumber || reservedPageNumber || null,
                    error: message
                };
                if (Number.isInteger(nextPageNumber)) {
                    state.nextPageNumber = Math.max(state.nextPageNumber || 1, nextPageNumber);
                }
                site.persistCrawlState?.();
            }
        };

    if (!isFullMode && plan.urlsToCrawl.length === 0) {
        console.log(`${site.name}: All sitemap URLs are up to date. Nothing to crawl.`);
        site.skipDefaultNavigationFinalize = true;
        return;
    }

    await runDefaultCrawl(incrementalContext);

    // Workflow-driven sites (admin) do not report pages one by one. When the whole
    // workflow set finished without an error, record the planned URLs as crawled so the
    // next run only repeats the workflows when the sitemap changes (or on --force/--full).
    if (workflowDriven) {
        const nowIso = new Date().toISOString();
        for (const url of plan.urlsToCrawl) {
            const entry = plan.eligibleMap.get(url) || {};
            const previous = state.urls[url] || {};
            state.urls[url] = {
                ...previous,
                source: plan.eligibleMap.has(url) ? "sitemap" : (previous.source || "discovered"),
                lastmod: entry.lastmod || previous.lastmod || null,
                crawledAt: nowIso,
                lastCheckedAt: nowIso,
                status: "ok",
                folderName: "__workflow__",
                logicVersion: plan.currentLogicHash
            };
        }
        site.persistCrawlState?.();
    }

    if (isFullMode) {
        state.lastFullCrawlAt = new Date().toISOString();
        site.persistCrawlState?.();
    } else {
        if (!state.lastFullCrawlAt && !cliOptions.only?.length) {
            state.lastFullCrawlAt = new Date().toISOString();
            site.persistCrawlState?.();
        }
        site.skipDefaultNavigationFinalize = true;
        rebuildSiteNavigation(site, outputRoot);
    }
}

function attachForgotPasswordCallbacks(site) {
    return {
        onEmailSubmitted() {
            if (!site.crawlState) return;
            site.crawlState.forgotPassword.emailSubmittedAt = new Date().toISOString();
            site.crawlState.forgotPassword.status = "submitted";
            site.persistCrawlState?.();
        },
        onWorkflowCompleted() {
            if (!site.crawlState) return;
            site.crawlState.forgotPassword.status = "ok";
            site.crawlState.forgotPassword.completedAt = new Date().toISOString();
            site.crawlState.forgotPassword.manualImagesHash = getManualForgotPasswordHash(site.id);
            site.persistCrawlState?.();
        }
    };
}

module.exports = {
    initSiteStateContext,
    runWithSitemapSupport,
    attachForgotPasswordCallbacks
};