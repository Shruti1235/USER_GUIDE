const { getDataDetailEndpoint } = require("../../common/urlManager");
 
const CLIENT_FILTER_PAGE_PATHS = new Set([
    "/find-and-nurture",
    "/procurement-notices",
    "/sam.gov-leads",
    "/recompetes"
]);
 
function waitForDashboardData(pageUrl) {
    return /^\/dashboard\/?$/.test(new URL(pageUrl).pathname);
}
 
function supportsDataDetailSidebar(pageUrl) {
    let parsedUrl;
    try {
        parsedUrl = new URL(pageUrl);
    } catch {
        return false;
    }
    return parsedUrl.hostname === "asponte-stg.nlproducts.net" &&
        getDataDetailEndpoint(parsedUrl.href) !== null;
}
 
function getClientDataDetailEndpoint(pageUrl) {
    try {
        const url = new URL(pageUrl);
        if (url.hostname.toLowerCase() !== "asponte-stg.nlproducts.net") {
            return null;
        }
        return getDataDetailEndpoint(url.href)?.toLowerCase() || null;
    } catch {
        return null;
    }
}
 
function isClientWageDeterminationDetail(pageUrl) {
    try {
        const url = new URL(pageUrl);
        const segments = url.pathname.split("/").filter(Boolean);
        return url.hostname.toLowerCase() === "asponte-stg.nlproducts.net" &&
            segments.length === 4 &&
            segments[0].toLowerCase() === "data" &&
            segments[1].toLowerCase() === "wage-determination" &&
            Boolean(segments[2] && segments[3]);
    } catch {
        return false;
    }
}
 
function isClientSavedFilterUrl(pageUrl) {
    try {
        const url = new URL(pageUrl);
        return url.hostname.toLowerCase() === "asponte-stg.nlproducts.net" &&
            url.pathname.replace(/\/+$/, "").toLowerCase() === "/saved-filters" &&
            url.search.length > 0;
    } catch {
        return false;
    }
}
 
function isClientNotificationsQueryUrl(pageUrl) {
    try {
        const url = new URL(pageUrl);
        return url.hostname.toLowerCase() === "asponte-stg.nlproducts.net" &&
            url.pathname.replace(/\/+$/, "").toLowerCase() === "/notifications" &&
            url.search.length > 0;
    } catch {
        return false;
    }
}
 
function shouldCrawlUrl(pageUrl, { site } = {}) {
    if (isClientNotificationsQueryUrl(pageUrl)) {
        return false;
    }
 
    if (site && isClientWageDeterminationDetail(pageUrl)) {
        if (site.clientWageDeterminationDetailSeen) {
            return false;
        }
        site.clientWageDeterminationDetailSeen = true;
        return true;
    }
 
    if (isClientSavedFilterUrl(pageUrl)) {
        return false;
    }
 
    const endpoint = getClientDataDetailEndpoint(pageUrl);
    if (!endpoint || !site) {
        return true;
    }
 
    site.clientDataDetailEndpoints ||= new Set();
    if (site.clientDataDetailEndpoints.has(endpoint)) {
        return false;
    }
 
    site.clientDataDetailEndpoints.add(endpoint);
    return true;
}
 
async function waitForClientFilterPageReady(page, pageUrl) {
    if (!CLIENT_FILTER_PAGE_PATHS.has(new URL(pageUrl).pathname)) {
        return;
    }
 
    console.log("Waiting for Client filter data to finish loading...");
 
    await page.waitForFunction(() => {
        const filterContainer = document.querySelector(
            ".main-section-area.find-nurture " +
            ".tab-pane.active.show #filter-container"
        );
 
        if (!filterContainer) {
            return false;
        }
 
        const rows = Array.from(
            filterContainer.querySelectorAll(".filter-row")
        );
 
        if (rows.length === 0) {
            return false;
        }
 
        const hasVisibleControl = row =>
            Array.from(
                row.querySelectorAll("input, select, .select2-container")
            ).some(control => {
                const style = window.getComputedStyle(control);
 
                return (
                    style.display !== "none" &&
                    style.visibility !== "hidden" &&
                    control.getClientRects().length > 0
                );
            });
 
        return rows.every(hasVisibleControl);
    }, undefined, {
        timeout: 45000
    });
 
    console.log("Client filter data loaded successfully.");
}
 
async function afterPageReady({ page, pageUrl, site }) {
    await waitForClientFilterPageReady(page, pageUrl);
 
    if (isClientWageDeterminationDetail(pageUrl)) {
        site.clientWageDeterminationDetailSeen = true;
    }
    const endpoint = getClientDataDetailEndpoint(pageUrl);
    if (endpoint) {
        site.clientDataDetailEndpoints ||= new Set();
        site.clientDataDetailEndpoints.add(endpoint);
    }
}
 
const clientCrawlHooks = {
    waitForDashboardData,
    shouldCrawlUrl,
    supportsDataDetailSidebar,
    afterPageReady
};
 
module.exports = {
    clientCrawlHooks
};
 
 
