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

const clientCrawlHooks = {
    waitForDashboardData,
    supportsDataDetailSidebar,
    afterPageReady: ({ page, pageUrl }) =>
        waitForClientFilterPageReady(page, pageUrl)
};

module.exports = {
    clientCrawlHooks
};
