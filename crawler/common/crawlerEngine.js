const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const {
    normalizeUrl,
    isDownloadUrl,
    isLogoutLink
} = require("./urlManager");
const { extractPageData } = require("./dataExtractor");
const {
    waitForPageReady,
    saveScreenshot,
    captureFormScreenshots,
    shouldCaptureFormScreenshots
} = require("./screenshot");
const { savePageOutput } = require("./outputManager");
const { crawlInteractiveStates } = require("./interactionCrawler");

function computeContentHash(pageData) {
    const normalized = (pageData.pageText || "")
        .replace(/\s+/g, " ")
        .trim();
    return crypto.createHash("sha256").update(normalized).digest("hex");
}

const DATA_DETAIL_SIDEBARS = [
    "aside",
    "[role='complementary']",
    "[class*='sidebar' i]",
    "[id*='sidebar' i]",
    "[aria-label*='sidebar' i]",
    "[class*='side-nav' i]",
    "[class*='sidenav' i]",
    "nav[aria-orientation='vertical']",
    "[role='tablist'][aria-orientation='vertical']"
].join(", ");

const DATA_DETAIL_SIDEBAR_CONTROLS = [
    "button",
    "[role='button']",
    "[role='tab']",
    "[role='menuitem']",
    "a[href]",
    "[onclick]",
    "[data-toggle='tab']",
    "[data-bs-toggle='tab']",
    "input[type='button']",
    "summary",
    "[tabindex]:not([tabindex='-1'])"
].join(", ");

function getSidebarControlLabel(control, index) {
    return (
        control.text ||
        control.ariaLabel ||
        control.title ||
        `sidebar-control-${index + 1}`
    );
}

async function crawlDataDetailSidebarStates({
    page,
    site,
    crawlerConfig,
    outputConfig,
    outputRoot,
    pageUrl,
    pageCount,
    maxPages,
    supportsDataDetailSidebar
}) {
    if (!supportsDataDetailSidebar?.(pageUrl)) {
        return pageCount;
    }

    const sidebars = page.locator(DATA_DETAIL_SIDEBARS);
    const sidebarCount = await sidebars.count();
    const controlsToClick = [];
    const seenControls = new Set();
    const initialVisibleText = (await page.locator("body").innerText())
        .replace(/\s+/g, " ")
        .trim();
    const seenSidebarContent = new Set([initialVisibleText]);

    for (let sidebarIndex = 0; sidebarIndex < sidebarCount; sidebarIndex++) {
        const controls = sidebars.nth(sidebarIndex)
            .locator(DATA_DETAIL_SIDEBAR_CONTROLS);
        const controlCount = await controls.count();

        for (let controlIndex = 0; controlIndex < controlCount; controlIndex++) {
            const control = controls.nth(controlIndex);
            if (!await control.isVisible()) {
                continue;
            }

            const details = await control.evaluate((element, currentUrl) => {
                const tagName = element.tagName.toLowerCase();
                const text = (element.innerText || "").replace(/\s+/g, " ").trim();
                const ariaLabel = element.getAttribute("aria-label") || "";
                const title = element.getAttribute("title") || "";
                const href = element.getAttribute("href");
                const buttonType = element.getAttribute("type") || "";
                const isDisabled =
                    element.matches(":disabled") ||
                    element.closest("[aria-disabled='true']") !== null;

                if (
                    (tagName === "button" && buttonType.toLowerCase() === "submit") ||
                    isDisabled ||
                    (element.closest("form") &&
                        tagName === "input" &&
                        element.type === "submit")
                ) {
                    return null;
                }

                if (
                    element.closest(
                        "[class*='filter' i], [id*='filter' i], " +
                        "[class*='faq' i], [id*='faq' i], .accordion"
                    ) ||
                    element.matches(
                        "input[type='checkbox'], input[type='radio'], " +
                        "[role='checkbox'], [role='switch'], [aria-checked]"
                    ) ||
                    element.querySelector(
                        "input[type='checkbox'], input[type='radio']"
                    )
                ) {
                    return null;
                }

                if (tagName === "a" && href) {
                    if (href.trim().startsWith("#")) {
                        return null;
                    }

                    if (
                        !href.startsWith("#") &&
                        href !== "#" &&
                        !/^javascript:/i.test(href)
                    ) {
                        let target;
                        try {
                            target = new URL(href, window.location.href);
                        } catch {
                            return null;
                        }

                        const current = new URL(currentUrl);
                        if (
                            target.origin !== current.origin ||
                            target.pathname !== current.pathname ||
                            target.search !== current.search
                        ) {
                            return null;
                        }
                    }
                }

                const className = typeof element.className === "string"
                    ? element.className
                    : "";
                const parentClassName =
                    typeof element.parentElement?.className === "string"
                        ? element.parentElement.className
                        : "";
                const isActive =
                    element.getAttribute("aria-selected") === "true" ||
                    element.getAttribute("aria-current") === "page" ||
                    element.getAttribute("aria-pressed") === "true" ||
                    /\b(active|selected|current)\b/i.test(className) ||
                    /\b(active|selected|current)\b/i.test(parentClassName);

                return {
                    tagName,
                    text,
                    ariaLabel,
                    title,
                    href,
                    className,
                    isActive
                };
            }, pageUrl);

            if (!details || details.isActive) {
                continue;
            }

            const key = [
                details.tagName,
                details.href || "",
                details.ariaLabel,
                details.title,
                details.text,
                details.className
            ].join("|");
            if (seenControls.has(key)) {
                continue;
            }
            seenControls.add(key);
            controlsToClick.push({
                sidebarIndex,
                controlIndex,
                label: getSidebarControlLabel(details, controlsToClick.length)
            });
        }
    }

    for (const controlInfo of controlsToClick) {
        if (maxPages > 0 && pageCount >= maxPages) {
            break;
        }

        const control = sidebars
            .nth(controlInfo.sidebarIndex)
            .locator(DATA_DETAIL_SIDEBAR_CONTROLS)
            .nth(controlInfo.controlIndex);
        if (!await control.isVisible()) {
            continue;
        }

        const isDisabled = await control.evaluate(element =>
            element.matches(":disabled") ||
            element.closest("[aria-disabled='true']") !== null
        );
        if (isDisabled || !await control.isEnabled()) {
            continue;
        }

        await control.click();

        const currentUrl = new URL(page.url());
        const originalUrl = new URL(pageUrl);
        if (
            currentUrl.origin !== originalUrl.origin ||
            currentUrl.pathname !== originalUrl.pathname ||
            currentUrl.search !== originalUrl.search
        ) {
            await page.goto(pageUrl, {
                waitUntil: crawlerConfig.waitUntil,
                timeout: crawlerConfig.timeout
            });
            await waitForPageReady(page, { waitForStableContent: true });
            continue;
        }

        if (currentUrl.hash !== originalUrl.hash) {
            await page.evaluate(url => {
                window.history.replaceState(
                    window.history.state,
                    "",
                    url
                );
            }, pageUrl);
        }

        if (crawlerConfig.waitTime > 0) {
            await page.waitForTimeout(crawlerConfig.waitTime);
        }
        await waitForPageReady(page, { waitForStableContent: true });

        const pageData = await extractPageData(page);
        const visibleText = (await page.locator("body").innerText())
            .replace(/\s+/g, " ")
            .trim();
        if (
            !visibleText ||
            seenSidebarContent.has(visibleText)
        ) {
            continue;
        }
        seenSidebarContent.add(visibleText);

        pageData.captureLabel = `data-sidebar-${controlInfo.label
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, "-")
            .replace(/^-|-$/g, "")}`;
        pageData.pageInfo.url = pageUrl;

        const outputPaths = savePageOutput({
            outputRoot,
            siteId: site.id,
            pageNumber: pageCount + 1,
            pageData,
            screenshotsEnabled: outputConfig.saveScreenshots,
            navigationTracker: site.navigationTracker,
            navigationContext: {
                interaction: {
                    type: "sidebar",
                    label: controlInfo.label,
                    parentUrl: pageUrl
                }
            }
        });
        if (outputConfig.saveScreenshots) {
            await saveScreenshot(
                page,
                outputPaths.screenshotPath,
                { allowFontFallback: true }
            );
        }

        pageCount++;
        console.log(
            `${site.name}: Sidebar state ${pageCount} saved successfully.`
        );
    }

    return pageCount;
}

async function crawlWebsite({
    page,
    site,
    crawlerConfig,
    outputConfig,
    siteHooks = {},
    incrementalContext = null
}) {
    console.log("\n======================================");
    console.log(`STARTING CRAWL: ${site.name}`);
    console.log("======================================\n");

    const outputRoot = path.resolve(
        process.cwd(),
        outputConfig.folder || "output"
    );

    const startUrl = normalizeUrl(
        site.crawlStartUrl,
        site,
        crawlerConfig
    );

    if (!startUrl || isDownloadUrl(startUrl)) {
        throw new Error(`${site.name}: Invalid crawling start URL.`);
    }

    const loginUrl = site.loginUrl
        ? normalizeUrl(site.loginUrl, site, crawlerConfig)
        : null;

    const isIncrementalPlan = Array.isArray(incrementalContext?.urlsToCrawl);
    const initialUrls = isIncrementalPlan
        ? incrementalContext.urlsToCrawl
        : [startUrl];

    const queue = [...initialUrls];
    const queuedUrls = new Set(initialUrls);
    const visitedUrls = new Set();

    const sitePagesRoot = path.join(outputRoot, site.id, "pages");
    function getNextAvailablePageNumber() {
        const usedNumbers = new Set();
        if (fs.existsSync(sitePagesRoot)) {
            for (const entry of fs.readdirSync(sitePagesRoot, { withFileTypes: true })) {
                if (!entry.isDirectory()) continue;
                const match = entry.name.match(/^(\d+)-/);
                if (match) {
                    usedNumbers.add(Number(match[1]));
                }
            }
        }
        let candidate = 1;
        while (usedNumbers.has(candidate)) {
            candidate++;
        }
        return candidate;
    }

    let pageCount = fs.existsSync(sitePagesRoot)
        ? fs.readdirSync(sitePagesRoot, { withFileTypes: true })
            .filter(d => d.isDirectory() && /^(\d+)-/.test(d.name)).length
        : 0;
    const failedPages = [];

    const seenInteractionControls = new Set();
    const seenFormShots = new Set();

    const maxPages = crawlerConfig.maxPages;

    while (queue.length > 0) {
        if (maxPages > 0 && pageCount >= maxPages) {
            console.log(
                `${site.name}: Maximum page limit (${maxPages}) reached.`
            );
            break;
        }

        const currentUrl = queue.shift();

        if (visitedUrls.has(currentUrl)) {
            continue;
        }

        visitedUrls.add(currentUrl);

        console.log("\n--------------------------------------");
        console.log(`Crawling page: ${currentUrl}`);
        console.log("--------------------------------------");

        const reservedNumberForAttempt = getNextAvailablePageNumber();
        site.currentWorkflowPageNumber = reservedNumberForAttempt;
        site.lastWorkflowFolderName = null;

        try {
            const response = await page.goto(currentUrl, {
                waitUntil: crawlerConfig.waitUntil,
                timeout: crawlerConfig.timeout
            });
            const responseHeaders = response ? response.headers() : {};
            const etag = responseHeaders["etag"] || null;
            const lastModified = responseHeaders["last-modified"] || null;

            const finalUrl = normalizeUrl(
                page.url(),
                site,
                crawlerConfig
            );

            if (!finalUrl) {
                console.log("Skipping page because its final URL is invalid.");
                continue;
            }

            if (finalUrl !== currentUrl && visitedUrls.has(finalUrl)) {
                console.log("Page already visited after redirect. Skipping.");
                continue;
            }

            visitedUrls.add(finalUrl);

            if (loginUrl && finalUrl === loginUrl) {
                console.log("Login page detected. Skipping.");
                continue;
            }

            const existingRecord =
                incrementalContext?.state?.urls?.[finalUrl] ||
                incrementalContext?.state?.urls?.[currentUrl] ||
                null;
            const rawExistingFolder = existingRecord?.folderName || null;
            const existingFolderName =
                rawExistingFolder &&
                rawExistingFolder !== "__workflow__" &&
                fs.existsSync(path.join(sitePagesRoot, rawExistingFolder))
                    ? rawExistingFolder
                    : null;
            const assignedPageNumber = existingFolderName
                ? Number((existingFolderName.match(/^(\d+)-/) || [])[1]) || reservedNumberForAttempt
                : reservedNumberForAttempt;
            site.currentWorkflowPageNumber = assignedPageNumber;

            const isVerifyOnly =
                incrementalContext?.verifyOnlyUrls?.has(finalUrl) ||
                incrementalContext?.verifyOnlyUrls?.has(currentUrl);

            await waitForPageReady(page, {
                waitForStableContent: true,
                waitForDashboardData: Boolean(
                    siteHooks.waitForDashboardData?.(finalUrl)
                )
            });

            if (isVerifyOnly) {
                const probeData = await extractPageData(page, {
                    ...(siteHooks.extractOptions || {})
                });
                const probeHash = computeContentHash(probeData);
                if (
                    existingRecord?.contentHash &&
                    existingRecord.contentHash === probeHash
                ) {
                    console.log(
                        `${site.name}: Discovered page unchanged (hash match); ` +
                        `skipping overwrite for ${finalUrl}.`
                    );
                    incrementalContext?.onPageUnchanged?.({
                        requestedUrl: currentUrl,
                        finalUrl
                    });
                    continue;
                }
            }

            await siteHooks.afterPageReady?.({ page, site, pageUrl: finalUrl });
            await site.navigationTracker?.observeNavigation(page);

            console.log("Extracting page information...");

            await siteHooks.beforeExtract?.({ page, site, pageUrl: finalUrl });
            const pageData = await extractPageData(page, {
                ...(siteHooks.extractOptions || {})
            });
            const contentHash = computeContentHash(pageData);

            let savedFolderName = existingFolderName;

            const skipPageCapture = Boolean(
                siteHooks.skipPageCapture?.({
                    site,
                    pageUrl: finalUrl,
                    pageData
                })
            );
            if (skipPageCapture) {
                const detectedWorkflowFolder =
                    site.lastWorkflowFolderName ||
                    (fs.existsSync(sitePagesRoot)
                        ? fs.readdirSync(sitePagesRoot)
                            .find(name => name.startsWith(`${String(assignedPageNumber).padStart(3, "0")}-`))
                        : null);
                savedFolderName = existingFolderName || detectedWorkflowFolder || "__workflow__";
                console.log(
                    `${site.name}: Default capture skipped because the ` +
                    "site workflow saved this page."
                );
            } else {
                const fallbackPageNumber = existingFolderName
                    ? assignedPageNumber
                    : getNextAvailablePageNumber();
                const outputPaths = savePageOutput({
                    outputRoot,
                    siteId: site.id,
                    pageNumber: fallbackPageNumber,
                    pageData,
                    existingFolderName,
                    screenshotsEnabled: outputConfig.saveScreenshots,
                    navigationTracker: site.navigationTracker,
                    navigationContext: {
                        captureType: "page",
                        requestedUrl: currentUrl
                    }
                });
                savedFolderName = path.basename(outputPaths.pageFolder);

                if (outputConfig.saveScreenshots) {
                    await saveScreenshot(
                        page,
                        outputPaths.screenshotPath,
                        { allowFontFallback: siteHooks.allowFontFallback !== false }
                    );

                    if (shouldCaptureFormScreenshots(outputConfig, site)) {
                        await captureFormScreenshots(
                            page,
                            outputPaths.screenshotPath,
                            {
                                seen: seenFormShots,
                                keyPrefix: new URL(finalUrl).pathname,
                                allowFontFallback: siteHooks.allowFontFallback !== false
                            }
                        );
                    }
                }
            }

            if (!existingFolderName) {
                pageCount++;
            }

            console.log(
                `${site.name}: Page ${savedFolderName !== "__workflow__" ? savedFolderName : assignedPageNumber} saved successfully.`
            );

            pageCount = await crawlDataDetailSidebarStates({
                page,
                site,
                crawlerConfig,
                outputConfig,
                outputRoot,
                pageUrl: finalUrl,
                pageCount,
                maxPages,
                supportsDataDetailSidebar:
                    siteHooks.supportsDataDetailSidebar
            });

            let interactionLinks = [];
            if (!siteHooks.skipInteractiveCrawl?.({
                site,
                pageUrl: finalUrl,
                pageData
            })) {
                const interactions = await crawlInteractiveStates({
                    page,
                    site,
                    crawlerConfig,
                    outputConfig,
                    outputRoot,
                    pageUrl: finalUrl,
                    pageCount,
                    maxPages,
                    seenGlobal: seenInteractionControls,
                    seenForms: seenFormShots,
                    basePageText: pageData.pageText,
                    shouldSkipInteraction: siteHooks.shouldSkipInteraction
                });
                pageCount = interactions.pageCount;
                interactionLinks = interactions.links;
            }

            incrementalContext?.onPageCrawled?.({
                requestedUrl: currentUrl,
                finalUrl,
                folderName: savedFolderName,
                nextPageNumber: getNextAvailablePageNumber(),
                contentHash,
                etag,
                lastModified
            });

            const links = [
                ...(pageData.allDiscoveredLinks || pageData.links || []),
                ...interactionLinks
            ];
            const menuLinks = new Set(
                (pageData.navigation || [])
                    .flatMap(navigation => navigation.links || [])
                    .map(link => normalizeUrl(
                        link.href,
                        site,
                        crawlerConfig
                    ))
                    .filter(Boolean)
            );

            for (const link of links) {
                if (isLogoutLink(link)) {
                    continue;
                }

                const normalizedLink = normalizeUrl(
                    link.href,
                    site,
                    crawlerConfig
                );

                if (!normalizedLink) {
                    continue;
                }

                if (isDownloadUrl(normalizedLink)) {
                    console.log(
                        `${site.name}: Skipping file/download link: ` +
                        normalizedLink
                    );
                    continue;
                }

                if (site.navigationTracker) {
                    site.navigationTracker.recordNavigation({
                        fromUrl: finalUrl,
                        toUrl: normalizedLink,
                        actionType: link.navigationType ||
                            (menuLinks.has(normalizedLink)
                                ? "menu-navigation"
                                : "link-navigation"),
                        navigationMethod: link.navigationType
                            ? "click"
                            : "crawler-discovered-link",
                        triggerText: link.text,
                        elementType: link.elementType || "link",
                        observedOnly: true
                    });
                }

                if (incrementalContext?.onlyMode) {
                    continue;
                }

                if (loginUrl && normalizedLink === loginUrl) {
                    continue;
                }

                if (
                    visitedUrls.has(normalizedLink) ||
                    queuedUrls.has(normalizedLink)
                ) {
                    continue;
                }

                if (
                    siteHooks.shouldCrawlUrl &&
                    !siteHooks.shouldCrawlUrl(normalizedLink, {
                        site,
                        fromUrl: finalUrl
                    })
                ) {
                    continue;
                }

                if (isIncrementalPlan) {
                    if (
                        incrementalContext?.managedSitemapUrls?.has(normalizedLink) ||
                        incrementalContext?.state?.urls?.[normalizedLink]?.status === "ok"
                    ) {
                        continue;
                    }
                }

                queue.push(normalizedLink);
                queuedUrls.add(normalizedLink);
            }

            console.log(`New links in queue: ${queue.length}`);
        } catch (error) {
            const message = error && error.message
                ? error.message
                : String(error);
            if (
                isDownloadUrl(currentUrl) ||
                /download is starting/i.test(message)
            ) {
                console.warn(
                    `${site.name}: Skipping download response for ` +
                    `${currentUrl}: ${message}`
                );
            } else if (!isIncrementalPlan && currentUrl === startUrl) {
                throw new Error(
                    `${site.name}: Failed to crawl required start page ` +
                    `${currentUrl}: ${message}`
                );
            } else {
                pageCount++;
                console.warn(
                    `${site.name}: Failed to crawl ${currentUrl} ` +
                    `(reserved slot #${reservedNumberForAttempt}); ` +
                    `continuing with the next page: ${message}`
                );
                failedPages.push({ url: currentUrl, message });
                incrementalContext?.onPageFailed?.({
                    url: currentUrl,
                    message,
                    reservedPageNumber: reservedNumberForAttempt,
                    nextPageNumber: getNextAvailablePageNumber()
                });
            }
        }

        if (
            queue.length > 0 &&
            crawlerConfig.delayBetweenPages > 0
        ) {
            await page.waitForTimeout(
                crawlerConfig.delayBetweenPages
            );
        }
    }

    if (failedPages.length > 0) {
        const failedPageList = failedPages
            .map(({ url, message }) => `${url} (${message})`)
            .join(", ");
        throw new Error(
            `${site.name}: Crawl incomplete; ${failedPages.length} page(s) ` +
            `failed: ${failedPageList}`
        );
    }

    console.log("\n======================================");
    console.log(`CRAWLING FINISHED: ${site.name}`);
    console.log(`Pages saved: ${pageCount}`);
    console.log("======================================\n");

    return {
        siteId: site.id,
        pagesSaved: pageCount
    };
}

module.exports = {
    crawlWebsite
};