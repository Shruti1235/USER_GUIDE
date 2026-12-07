const {
    getDataDetailEndpoint,
    isWageDeterminationDetailUrl
} = require("../../common/urlManager");
const { runClausesWorkflow } = require("./clausesWorkflow");
const { runCompareClausesWorkflow } = require("./compareClausesWorkflow");
const { runPeopleVendorsWorkflow } = require("./peopleWorkflow");
const { runAwardsWorkflow } = require("./awardsWorkflow");
const {
    getDetailIdentity,
    runPublicDataDetailWorkflow
} = require("./dataDetailWorkflow");

const BLOCKED_PUBLIC_PATHS = new Set([
    "/data/solicitation/w912mvd230002/0000a39852304b0d950f8e7b688ffb3c",
    "/about/schedule-a-demo",
    "/solicitations",
    "/data/vendor",
    "/cookie-policy",
    "/privacy-policy",
    "/terms-of-use",
    "/accessibility"
]);

function isPublicPortalHost(url, site) {
    const host = url.hostname.toLowerCase();
    const configuredHost = site?.parsedStartUrl?.hostname?.toLowerCase();
    return (
        host === "www.nlproducts.net" ||
        host === "www.govcon360.ai" ||
        (Boolean(configuredHost) && host === configuredHost)
    );
}

async function waitForInitialPublicPageRender(page, site, pageUrl) {
    site.publicRenderedPageCount = (site.publicRenderedPageCount || 0) + 1;
    if (site.publicRenderedPageCount > 2) {
        return;
    }

    console.log(
        `Waiting for public page ${site.publicRenderedPageCount} content to render...`
    );

    try {
        await page.waitForLoadState("networkidle", { timeout: 15000 });
    } catch (error) {
        if (error.name !== "TimeoutError") {
            throw error;
        }
        console.warn(
            `Public page ${pageUrl} did not reach network idle; ` +
            "waiting for visible page content instead."
        );
    }

    await page.evaluate(() => Promise.race([
        document.fonts?.ready || Promise.resolve(),
        new Promise(resolve => setTimeout(resolve, 5000))
    ]));

    const parsedPageUrl = new URL(pageUrl);
    if (/^\/(?:home)?\/?$/i.test(parsedPageUrl.pathname)) {
        await page.waitForFunction(() => {
            const heading = Array.from(document.querySelectorAll("h1"))
                .find(element => element.innerText.replace(/\s+/g, " ")
                    .trim() === "Government Contracting Software, Simplified.");
            if (!heading || !heading.getClientRects().length) {
                return false;
            }

            let element = heading;
            while (element && element !== document.body) {
                const style = window.getComputedStyle(element);
                if (
                    style.display === "none" ||
                    style.visibility === "hidden" ||
                    Number.parseFloat(style.opacity) < 0.95
                ) {
                    return false;
                }
                element = element.parentElement;
            }

            const rect = heading.getBoundingClientRect();
            return rect.width > 0 && rect.height > 0;
        }, null, { timeout: 45000, polling: 250 });
    }

    try {
        await page.waitForFunction(() => {
            const main = document.querySelector(
                "main, [role='main'], #content, #main-content, " +
                ".portlet-layout, .layout-content"
            );
            if (!main) {
                return false;
            }

            const visibleHeading = Array.from(
                main.querySelectorAll("h1, h2, h3")
            ).some(element => {
                const style = window.getComputedStyle(element);
                return (
                    style.display !== "none" &&
                    style.visibility !== "hidden" &&
                    element.getClientRects().length > 0 &&
                    element.innerText.trim().length > 0
                );
            });
            const text = main.innerText.replace(/\s+/g, " ").trim();
            const loading = Array.from(main.querySelectorAll(
                "[aria-busy='true'], [role='progressbar'], " +
                ".page-skeleton, .main-loader, " +
                "[class*='spinner' i], [class*='loading' i], " +
                "[class*='loader' i]"
            )).some(element => {
                const style = window.getComputedStyle(element);
                return (
                    style.display !== "none" &&
                    style.visibility !== "hidden" &&
                    Number.parseFloat(style.opacity) !== 0 &&
                    element.getClientRects().length > 0
                );
            });

            return !loading && (visibleHeading || text.length >= 100);
        }, null, { timeout: 30000, polling: 250 });

        await page.waitForFunction(() => {
            const main = document.querySelector(
                "main, [role='main'], #content, #main-content, " +
                ".portlet-layout, .layout-content"
            );
            if (!main) {
                return false;
            }

            const text = main.innerText.replace(/\s+/g, " ").trim();
            const signature = `${text}|${main.scrollHeight}`;
            const now = Date.now();
            const previous = window.__crawlerPublicContentStability;
            if (!previous || previous.signature !== signature) {
                window.__crawlerPublicContentStability = {
                    signature,
                    since: now
                };
                return false;
            }
            return now - previous.since >= 1200;
        }, null, { timeout: 15000, polling: 250 });
    } catch (error) {
        if (error.name !== "TimeoutError") {
            throw error;
        }
        console.warn(
            `Public page ${pageUrl} content did not fully stabilize; ` +
            "capturing after the extended render wait."
        );
    }
}

function shouldSkipInteraction({ pageUrl, label, site }) {
    try {
        const url = new URL(pageUrl);
        return (
            isPublicPortalHost(url, site) &&
            /^\/pricing\/?$/i.test(url.pathname) &&
            /^annual\s+billing$/i.test(String(label || "").trim())
        );
    } catch {
        return false;
    }
}

function skipPageCapture({ pageUrl, site }) {
    try {
        const url = new URL(pageUrl);
        if (!isPublicPortalHost(url, site)) {
            return false;
        }
        if (/^\/data\/compare-clauses\/?$/i.test(url.pathname)) {
            return site.publicCompareClausesWorkflowDone === true;
        }
        if (/^\/data\/awards\/?$/i.test(url.pathname)) {
            return site.publicAwardsWorkflowDone === true;
        }
        if (/^\/data\/people\/?$/i.test(url.pathname)) {
            return site.publicPeopleWorkflowDone === true;
        }
        if (/^\/data\/clauses\/?$/i.test(url.pathname)) {
            return site.publicClausesWorkflowDone === true;
        }
        if (site.publicDetailCaptureUrls?.has(url.href)) {
            return true;
        }
        return false;
    } catch {
        return false;
    }
}

function skipInteractiveCrawl({ pageUrl, site }) {
    try {
        const url = new URL(pageUrl);
        if (
            isPublicPortalHost(url, site) &&
            getDetailIdentity(url.href) &&
            site.publicDetailCaptureUrls?.has(url.href)
        ) {
            return true;
        }
    } catch {
        return false;
    }
    return skipPageCapture({ pageUrl, site });
}

function getPublicDataDetailEndpoint(pageUrl, site) {
    try {
        const parsedUrl = new URL(pageUrl);
        if (!isPublicPortalHost(parsedUrl, site)) {
            return null;
        }
        return getDataDetailEndpoint(parsedUrl.href)?.toLowerCase() || null;
    } catch {
        return null;
    }
}

function shouldCrawlUrl(pageUrl, { site } = {}) {
    try {
        const url = new URL(pageUrl);
        const pathname = url.pathname.replace(/\/+$/, "").toLowerCase();
        if (isPublicPortalHost(url, site)) {
            if (pathname === "" || BLOCKED_PUBLIC_PATHS.has(pathname)) {
                console.log(`Skipping excluded public page: ${pageUrl}`);
                return false;
            }
            if (url.searchParams.has("start")) {
                return false;
            }
        }

        const segments = pathname.split("/").filter(Boolean);
        if (
            isPublicPortalHost(url, site) &&
            isWageDeterminationDetailUrl(url.href) &&
            segments.length === 4
        ) {
            const onlyWageDetail =
                "/data/wage-determination/1986-0497/61";
            if (pathname !== onlyWageDetail) {
                console.log(
                    `Skipping additional wage determination detail page: ${pageUrl}`
                );
                return false;
            }
        }
    } catch {
        return true;
    }

    const endpoint = getPublicDataDetailEndpoint(pageUrl, site);
    if (!endpoint) {
        return true;
    }

    site.publicDataDetailEndpoints ||= new Set();
    if (site.publicDataDetailEndpoints.has(endpoint)) {
        return false;
    }

    site.publicDataDetailEndpoints.add(endpoint);
    return true;
}

async function afterPageReady({ page, site, pageUrl }) {
    await waitForInitialPublicPageRender(page, site, pageUrl);

    try {
        await runPublicDataDetailWorkflow({ page, site, pageUrl });
    } catch (error) {
        console.warn(
            `Public data detail workflow failed on ${pageUrl}: ` +
            `${error.message || error}`
        );
    }

    const endpoint = getPublicDataDetailEndpoint(pageUrl, site);
    if (endpoint) {
        site.publicDataDetailEndpoints ||= new Set();
        site.publicDataDetailEndpoints.add(endpoint);
    }

    try {
        const clausesSaved = await runClausesWorkflow({ page, site, pageUrl });
        if (
            clausesSaved !== false &&
            /^\/data\/clauses\/?$/i.test(new URL(pageUrl).pathname)
        ) {
            site.publicClausesWorkflowDone = true;
        }
    } catch (error) {
        console.warn(
            `Public clauses workflow failed on ${pageUrl}; ` +
            `continuing the page crawl: ${error.message || error}`
        );
    }

    try {
        const compareSaved = await runCompareClausesWorkflow({ page, site, pageUrl });
        if (
            compareSaved !== false &&
            /^\/data\/compare-clauses\/?$/i.test(new URL(pageUrl).pathname)
        ) {
            site.publicCompareClausesWorkflowDone = true;
        }
    } catch (error) {
        console.warn(
            `Public Compare Clauses workflow failed on ${pageUrl}; ` +
            `continuing the page crawl: ${error.message || error}`
        );
    }

    try {
        const peopleSaved = await runPeopleVendorsWorkflow({ page, site, pageUrl });
        if (
            peopleSaved !== false &&
            /^\/data\/people\/?$/i.test(new URL(pageUrl).pathname)
        ) {
            site.publicPeopleWorkflowDone = true;
        }
    } catch (error) {
        console.warn(
            `Public people workflow failed on ${pageUrl}; ` +
            `continuing the page crawl: ${error.message || error}`
        );
    }

    try {
        const awardsSaved = await runAwardsWorkflow({ page, site, pageUrl });
        if (
            awardsSaved !== false &&
            /^\/data\/awards\/?$/i.test(new URL(pageUrl).pathname)
        ) {
            site.publicAwardsWorkflowDone = true;
        }
    } catch (error) {
        console.warn(
            `Public awards workflow failed on ${pageUrl}; ` +
            `continuing the page crawl: ${error.message || error}`
        );
    }
}

module.exports = {
    publicCrawlHooks: {
        shouldCrawlUrl,
        shouldSkipInteraction,
        skipPageCapture,
        skipInteractiveCrawl,
        afterPageReady
    }
};