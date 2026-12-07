const { isClientAwardsPage, runClientAwardsWorkflow } = require("./awardsWorkflow");
const {
    isClientLeadWorkspacePage,
    runClientLeadWorkspaceWorkflow
} = require("./leadWorkspaceWorkflow");
const {
    isClientFindNurturePage,
    runClientFindNurtureWorkflow
} = require("./findNurtureWorkflow");
const {
    getClientLeadListingPage,
    runClientLeadListingWorkflow
} = require("./leadListingsWorkflow");
const {
    isClientPartnerFinderPage,
    runClientPartnerFinderWorkflow
} = require("./partnerFinderWorkflow");
const {
    isClientMyPartnersPage,
    runClientMyPartnersWorkflow
} = require("./myPartnersWorkflow");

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
    return getClientDataDetailEndpoint(parsedUrl.href) !== null;
}

function supportsClientDataDetailSidebar(pageUrl, { site } = {}) {
    const leadListing = getClientLeadListingPage(pageUrl);
    if ((isClientAwardsPage(pageUrl) && (
        site?.clientAwardsWorkflowCaptured || site?.clientAwardsWorkflowCaptureFailed
    )) || (isClientLeadWorkspacePage(pageUrl) && (
        site?.clientLeadWorkspaceWorkflowCaptured || site?.clientLeadWorkspaceWorkflowCaptureFailed
    )) || (isClientFindNurturePage(pageUrl) && (
        site?.clientFindNurtureWorkflowCaptured || site?.clientFindNurtureWorkflowCaptureFailed
    )) || (leadListing && (
        site?.clientLeadListingWorkflowsCaptured?.has(leadListing.key) ||
        site?.clientLeadListingWorkflowsCaptureFailed?.has(leadListing.key)
    ))) {
        return false;
    }
    return supportsDataDetailSidebar(pageUrl);
}

function getClientDataDetailEndpoint(pageUrl) {
    try {
        const url = new URL(pageUrl);
        if (url.hostname.toLowerCase() !== "asponte-stg.nlproducts.net") {
            return null;
        }
        const segments = url.pathname.split("/").filter(Boolean);
        if (segments.length !== 3 || !/^(data|data2)$/i.test(segments[0])) {
            return null;
        }
        return `${segments[0]}/${segments[1]}`.toLowerCase();
    } catch {
        return null;
    }
}

<<<<<<< HEAD
=======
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

>>>>>>> b454b7cf685dc6f58144e59307d4787fce1e878b
function isClientSavedFilterUrl(pageUrl) {
    try {
        const url = new URL(pageUrl);
        return url.hostname.toLowerCase() === "asponte-stg.nlproducts.net" &&
            url.pathname.replace(/\/+$/, "").toLowerCase() === "/saved-filters" &&
            url.search.length > 0;
    } catch {
        return false;
<<<<<<< HEAD
=======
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
>>>>>>> b454b7cf685dc6f58144e59307d4787fce1e878b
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

function isClientDataRecordDetail(pageUrl) {
    try {
        const url = new URL(pageUrl);
        if (url.hostname.toLowerCase() !== "asponte-stg.nlproducts.net") {
            return false;
        }
        const segments = url.pathname.split("/").filter(Boolean);
        // Allow /data/{record-type}/{record-id}; stop deeper variants such as
        // /data/solicitation/{record-id}/{document-or-user-token}.
        return segments.length >= 4 &&
            /^(data|data2)$/i.test(segments[0]);
    } catch {
        return false;
    }
}

function shouldCrawlUrl(pageUrl, { site } = {}) {
    // Keep category pages and one-ID record URLs crawlable. Exclude only URLs
    // that continue beneath that record ID, which can create repeated captures.
    if (isClientDataRecordDetail(pageUrl)) {
        return false;
    }

    if (isClientNotificationsQueryUrl(pageUrl)) {
        return false;
    }

    if (isClientSavedFilterUrl(pageUrl)) {
        return false;
    }

    const endpoint = getClientDataDetailEndpoint(pageUrl);
    if (endpoint && site) {
        // Capture one representative detail record per resource type (for
        // example, one solicitation, one award, and one vehicle), including
        // its sidebar. Skip further IDs of a type after the first is queued.
        site.clientDataDetailEndpoints ||= new Set();
        if (site.clientDataDetailEndpoints.has(endpoint)) return false;
        site.clientDataDetailEndpoints.add(endpoint);
    }
    return true;
}

async function waitForClientFilterPageReady(page, pageUrl) {
    const pathname = new URL(pageUrl).pathname.replace(/\/+$/, "").toLowerCase();
    // Lead listing pages use their own workflow readiness checks. This shared
    // filter-container layout belongs to Find and Nurture only.
    if (pathname !== "/find-and-nurture" ||
        !CLIENT_FILTER_PAGE_PATHS.has(pathname)) {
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
<<<<<<< HEAD
=======

    if (isClientWageDeterminationDetail(pageUrl)) {
        site.clientWageDeterminationDetailSeen = true;
    }
>>>>>>> b454b7cf685dc6f58144e59307d4787fce1e878b
    const endpoint = getClientDataDetailEndpoint(pageUrl);
    if (endpoint) {
        site.clientDataDetailEndpoints ||= new Set();
        site.clientDataDetailEndpoints.add(endpoint);
    }
}

async function beforeExtract({ page, pageUrl, site }) {
    await runClientAwardsWorkflow({ page, site, pageUrl });
    await runClientLeadWorkspaceWorkflow({ page, site, pageUrl });
    await runClientFindNurtureWorkflow({ page, site, pageUrl });
    await runClientLeadListingWorkflow({ page, site, pageUrl });
    await runClientPartnerFinderWorkflow({ page, site, pageUrl });
    await runClientMyPartnersWorkflow({ page, site, pageUrl });
}

function skipPageCapture({ pageUrl, site }) {
    const leadListing = getClientLeadListingPage(pageUrl);
    const partnerFinder = isClientPartnerFinderPage(pageUrl);
    const myPartners = isClientMyPartnersPage(pageUrl);
    return (isClientAwardsPage(pageUrl) &&
        (site?.clientAwardsWorkflowCaptured === true ||
            site?.clientAwardsWorkflowCaptureFailed === true)) ||
        (isClientLeadWorkspacePage(pageUrl) &&
            (site?.clientLeadWorkspaceWorkflowCaptured === true ||
                site?.clientLeadWorkspaceWorkflowCaptureFailed === true)) ||
        (isClientFindNurturePage(pageUrl) &&
            (site?.clientFindNurtureWorkflowCaptured === true ||
            site?.clientFindNurtureWorkflowCaptureFailed === true)) ||
        (leadListing && (
            site?.clientLeadListingWorkflowsCaptured?.has(leadListing.key) === true ||
            site?.clientLeadListingWorkflowsCaptureFailed?.has(leadListing.key) === true
        )) ||
        (partnerFinder && (
            site?.clientPartnerFinderWorkflowCaptured === true ||
            site?.clientPartnerFinderWorkflowCaptureFailed === true
        )) ||
        (myPartners && (
            site?.clientMyPartnersWorkflowCaptured === true ||
            site?.clientMyPartnersWorkflowCaptureFailed === true
        ));
}

function skipInteractiveCrawl({ pageUrl, site }) {
    const leadListing = getClientLeadListingPage(pageUrl);
    const partnerFinder = isClientPartnerFinderPage(pageUrl);
    const myPartners = isClientMyPartnersPage(pageUrl);
    return (isClientAwardsPage(pageUrl) &&
        (site?.clientAwardsWorkflowCaptured === true ||
            site?.clientAwardsWorkflowCaptureFailed === true)) ||
        (isClientLeadWorkspacePage(pageUrl) &&
            (site?.clientLeadWorkspaceWorkflowCaptured === true ||
                site?.clientLeadWorkspaceWorkflowCaptureFailed === true)) ||
        (isClientFindNurturePage(pageUrl) &&
            (site?.clientFindNurtureWorkflowCaptured === true ||
            site?.clientFindNurtureWorkflowCaptureFailed === true)) ||
        (leadListing && (
            site?.clientLeadListingWorkflowsCaptured?.has(leadListing.key) === true ||
            site?.clientLeadListingWorkflowsCaptureFailed?.has(leadListing.key) === true
        )) ||
        (partnerFinder && (
            site?.clientPartnerFinderWorkflowCaptured === true ||
            site?.clientPartnerFinderWorkflowCaptureFailed === true
        )) ||
        (myPartners && (
            site?.clientMyPartnersWorkflowCaptured === true ||
            site?.clientMyPartnersWorkflowCaptureFailed === true
        ));
}

const clientCrawlHooks = {
    waitForDashboardData,
    shouldCrawlUrl,
    supportsDataDetailSidebar: supportsClientDataDetailSidebar,
    afterPageReady,
    beforeExtract,
    skipPageCapture,
    skipInteractiveCrawl
};

module.exports = {
    clientCrawlHooks
};
