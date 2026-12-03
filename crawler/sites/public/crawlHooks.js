const {
    getDataDetailEndpoint,
    isWageDeterminationDetailUrl
} = require("../../common/urlManager");
const { runClausesWorkflow } = require("./clausesWorkflow");
const { runCompareClausesWorkflow } = require("./compareClausesWorkflow");
const { runPeopleVendorsWorkflow } = require("./peopleWorkflow");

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

function supportsDataDetailSidebar(pageUrl) {
    let parsedUrl;
    try {
        parsedUrl = new URL(pageUrl);
    } catch {
        return false;
    }
    return parsedUrl.hostname === "www.nlproducts.net" &&
        getDataDetailEndpoint(parsedUrl.href) !== null;
}

function shouldSkipInteraction({ pageUrl, label }) {
    try {
        const url = new URL(pageUrl);
        return (
            url.hostname.toLowerCase() === "www.nlproducts.net" &&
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
        if (url.hostname.toLowerCase() !== "www.nlproducts.net") {
            return false;
        }
        if (/^\/data\/people\/?$/i.test(url.pathname)) {
            return site.publicPeopleWorkflowDone === true;
        }
        if (/^\/data\/clauses\/?$/i.test(url.pathname)) {
            return site.publicClausesWorkflowDone === true;
        }
        return false;
    } catch {
        return false;
    }
}

function skipInteractiveCrawl({ pageUrl, site }) {
    return skipPageCapture({ pageUrl, site });
}

function getPublicDataDetailEndpoint(pageUrl) {
    try {
        const parsedUrl = new URL(pageUrl);
        if (parsedUrl.hostname.toLowerCase() !== "www.nlproducts.net") {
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
        const segments = pathname.split("/").filter(Boolean);
        if (
            url.hostname.toLowerCase() === "www.nlproducts.net" &&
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

    const endpoint = getPublicDataDetailEndpoint(pageUrl);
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

    const endpoint = getPublicDataDetailEndpoint(pageUrl);
    if (endpoint) {
        site.publicDataDetailEndpoints ||= new Set();
        site.publicDataDetailEndpoints.add(endpoint);
    }

    try {
        await runClausesWorkflow({ page, site, pageUrl });
        if (/^\/data\/clauses\/?$/i.test(new URL(pageUrl).pathname)) {
            site.publicClausesWorkflowDone = true;
        }
    } catch (error) {
        console.warn(
            `Public clauses workflow failed on ${pageUrl}; ` +
            `continuing the page crawl: ${error.message || error}`
        );
    }
    try {
        await runCompareClausesWorkflow({ page, site, pageUrl });
    } catch (error) {
        console.warn(
            `Public Compare Clauses workflow failed on ${pageUrl}; ` +
            `continuing the page crawl: ${error.message || error}`
        );
    }
    try {
        await runPeopleVendorsWorkflow({ page, site, pageUrl });
        if (/^\/data\/people\/?$/i.test(new URL(pageUrl).pathname)) {
            site.publicPeopleWorkflowDone = true;
        }
    } catch (error) {
        console.warn(
            `Public people workflow failed on ${pageUrl}; ` +
            `continuing the page crawl: ${error.message || error}`
        );
    }
}

module.exports = {
    publicCrawlHooks: {
        supportsDataDetailSidebar,
        shouldCrawlUrl,
        shouldSkipInteraction,
        skipPageCapture,
        skipInteractiveCrawl,
        afterPageReady
    }
};
