const fs = require("fs");
const path = require("path");
const { extractPageData } = require("../../common/dataExtractor");
const { recordPageCapture } = require("../../common/outputManager");
const { getClientWorkflowStateDirectory } = require("./workflowOutput");

const CLIENT_HOST = "asponte-stg.nlproducts.net";
const PARTNER_FINDER_PATH = /^\/partner-finder\/?$/i;

function isClientPartnerFinderPage(pageUrl) {
    try {
        const url = new URL(pageUrl);
        return url.hostname.toLowerCase() === CLIENT_HOST &&
            PARTNER_FINDER_PATH.test(url.pathname);
    } catch {
        return false;
    }
}

async function captureState(page, site, parentUrl, state) {
    const outputRoot = site.clientOutputConfig?.outputRoot;
    if (!outputRoot) throw new Error("Client Partner Finder output path is missing.");

    const folderPath = getClientWorkflowStateDirectory(
        site, "partner-finder-workflow", state.folder
    );
    const jsonPath = path.join(folderPath, state.file + ".json");
    const screenshotPath = path.join(folderPath, "screenshot.png");
    const currentUrl = page.url();
    const pageData = await extractPageData(page, {
        excludeSelectors: ["footer", "[role='contentinfo']"]
    });
    pageData.pageInfo.url = currentUrl;
    pageData.captureLabel = "client-partner-finder-" + state.file;
    if (state.interaction) {
        pageData.interaction = { ...state.interaction, parentUrl };
    }

    fs.mkdirSync(folderPath, { recursive: true });
    await page.screenshot({
        path: screenshotPath,
        fullPage: true,
        animations: "disabled"
    });
    fs.writeFileSync(jsonPath, JSON.stringify(pageData, null, 2), "utf8");
    recordPageCapture(
        site.navigationTracker,
        pageData,
        { jsonPath, screenshotPath },
        state.interaction
            ? { interaction: pageData.interaction }
            : { captureType: "page", requestedUrl: currentUrl }
    );
    console.log("Client Partner Finder " + state.file + " capture saved: " + jsonPath);
}

async function waitForPartnerFinderReady(page) {
    await page.getByRole("heading", { name: "Partner Finder", exact: true }).waitFor({
        state: "visible",
        timeout: 30000
    });
    await page.locator("#awardsTable").waitFor({
        state: "visible",
        timeout: 45000
    });
    await page.waitForFunction(() => {
        const table = document.querySelector("#awardsTable");
        const resultText = document.body?.innerText || "";
        return Boolean(table?.querySelector("tbody tr") &&
            /Showing\s+1\s+to\s+\d+\s+of\s+[\d,]+\s+entries/i.test(resultText));
    }, undefined, { timeout: 60000, polling: 300 });
    await page.waitForTimeout(500);
}

async function expandFirstPartnerFilter(page) {
    const firstAccordion = page.locator("#accordionExample .card-header").first();
    const toggle = firstAccordion.locator("a[aria-controls]");
    await toggle.waitFor({ state: "visible", timeout: 15000 });

    if (await toggle.getAttribute("aria-expanded") !== "true") {
        const plusIcon = firstAccordion.locator(".minus-plus");
        await plusIcon.click({ timeout: 10000 });
        await page.waitForFunction(() => {
            const firstToggle = document.querySelector(
                "#accordionExample .card-header a[aria-controls]"
            );
            return firstToggle?.getAttribute("aria-expanded") === "true";
        }, undefined, { timeout: 10000, polling: 200 });
    }
    await page.locator("#accordionExample .card-body").first().waitFor({
        state: "visible",
        timeout: 10000
    });
    await page.waitForTimeout(400);
}

async function waitForShortlistedPage(page) {
    await page.getByRole("heading", { name: "Shortlisted", exact: true }).waitFor({
        state: "visible",
        timeout: 30000
    });
    await page.waitForFunction(() => {
        const text = document.body?.innerText || "";
        if (!/Shortlisted/.test(text)) return false;
        const fingerprint = text.replace(/\s+/g, " ").trim();
        const state = window.__clientShortlistedPageStable;
        if (!state || state.fingerprint !== fingerprint) {
            window.__clientShortlistedPageStable = { fingerprint, since: Date.now() };
            return false;
        }
        return Date.now() - state.since >= 1000;
    }, undefined, { timeout: 30000, polling: 250 });
    await page.waitForTimeout(500);
}

async function runClientPartnerFinderWorkflow({ page, site, pageUrl }) {
    if (!isClientPartnerFinderPage(pageUrl) || site.clientPartnerFinderWorkflowAttempted) {
        return false;
    }
    site.clientPartnerFinderWorkflowAttempted = true;

    try {
        await waitForPartnerFinderReady(page);
        await captureState(page, site, pageUrl, {
            folder: "001-default",
            file: "partner-finder"
        });
        site.clientPartnerFinderWorkflowCaptured = true;
    } catch (error) {
        site.clientPartnerFinderWorkflowCaptureFailed = true;
        console.error("Client Partner Finder default capture failed: " + error.message);
        return false;
    }

    try {
        await expandFirstPartnerFilter(page);
        await captureState(page, site, pageUrl, {
            folder: "002-plus",
            file: "plus",
            interaction: {
                type: "expand-filter",
                label: "Expand the first Partner Finder filter accordion"
            }
        });
    } catch (error) {
        console.warn("Client Partner Finder plus step failed: " + error.message);
    }

    try {
        let shortlistedButton = page.locator(
            ".bar_search button.btn-secondary"
        ).filter({ hasText: /Shortlisted/i }).first();
        if (!await shortlistedButton.isVisible().catch(() => false)) {
            shortlistedButton = page.locator("button")
                .filter({ hasText: /^\s*Shortlisted\s*$/i }).first();
        }
        await shortlistedButton.waitFor({ state: "visible", timeout: 15000 });
        await shortlistedButton.scrollIntoViewIfNeeded();
        await shortlistedButton.click({ timeout: 10000 });
        await waitForShortlistedPage(page);
        await captureState(page, site, pageUrl, {
            folder: "003-shortlisted",
            file: "shortlisted",
            interaction: {
                type: "open-shortlisted",
                label: "Open the Shortlisted partners page"
            }
        });
    } catch (error) {
        console.warn("Client Partner Finder Shortlisted step failed: " + error.message);
    }

    try {
        const finderHeading = page.getByRole("heading", {
            name: "Partner Finder",
            exact: true
        });
        if (!isClientPartnerFinderPage(page.url()) ||
            !await finderHeading.isVisible().catch(() => false)) {
            await page.goto(pageUrl, { waitUntil: "domcontentloaded", timeout: 60000 });
            await waitForPartnerFinderReady(page);
        }
    } catch (error) {
        console.warn("Client Partner Finder page could not be restored after workflow: " + error.message);
    }
    return true;
}

module.exports = {
    isClientPartnerFinderPage,
    runClientPartnerFinderWorkflow
};
