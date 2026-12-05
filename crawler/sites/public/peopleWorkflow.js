const fs = require("fs");
const path = require("path");
const {
    extractPageData
} = require("../../common/dataExtractor");
const {
    saveScreenshot,
    waitForPageReady
} = require("../../common/screenshot");
const { recordPageCapture } = require("../../common/outputManager");

const PEOPLE_PATH = /^\/data\/people\/?$/i;

async function firstVisible(locator) {
    for (let index = 0; index < await locator.count(); index++) {
        const candidate = locator.nth(index);
        if (await candidate.isVisible()) {
            return candidate;
        }
    }
    return null;
}

async function clickVendors(page) {
    const controls = [
        page.getByRole("tab", { name: "Vendors", exact: true }),
        page.getByRole("button", { name: "Vendors", exact: true }),
        page.getByRole("link", { name: "Vendors", exact: true }),
        page.getByText("Vendors", { exact: true })
    ];

    for (const locator of controls) {
        const control = await firstVisible(locator);
        if (control) {
            await control.click();
            return;
        }
    }

    throw new Error(
        'Public people workflow could not find a visible "Vendors" control.'
    );
}

async function capturePeopleState(page, site, captureLabel) {
    await waitForPageReady(page, { waitForStableContent: true });
    const pageData = await extractPageData(page, {
        excludeSelectors: ["footer", "[role='contentinfo']"]
    });
    pageData.captureLabel = captureLabel;

    const output = site.publicOutputConfig;
    if (!output?.outputRoot) {
        throw new Error(
            "Public people workflow output configuration is missing."
        );
    }

    const prefix = String(site.currentWorkflowPageNumber || 30).padStart(3, "0");
    const stateFolder = path.join(
        output.outputRoot,
        "public",
        "pages",
        `${prefix}-people-workflow`,
        captureLabel
    );
    fs.mkdirSync(stateFolder, { recursive: true });
    const jsonPath = path.join(stateFolder, `${captureLabel}.json`);
    const screenshotPath = path.join(stateFolder, "screenshot.png");
    const interaction = captureLabel === "people-vendors"
        ? {
            type: "tab",
            label: "Vendors",
            parentUrl: pageData.pageInfo.url
        }
        : null;
    if (interaction) {
        pageData.interaction = interaction;
    }
    recordPageCapture(
        site.navigationTracker,
        pageData,
        {
            jsonPath,
            screenshotPath: output.saveScreenshots ? screenshotPath : null
        },
        interaction ? { interaction } : undefined
    );
    fs.writeFileSync(jsonPath, JSON.stringify(pageData, null, 2), "utf8");
    console.log(`JSON saved: ${jsonPath}`);

    if (output.saveScreenshots) {
        await saveScreenshot(page, screenshotPath, {
            allowFontFallback: true
        });
    }
}

async function runPeopleVendorsWorkflow({ page, site, pageUrl }) {
    let url;
    try {
        url = new URL(pageUrl);
    } catch {
        return false;
    }

    const allowedHosts = new Set([
        "www.nlproducts.net",
        "www.govcon360.ai",
        site?.parsedStartUrl?.hostname?.toLowerCase()
    ].filter(Boolean));

    if (
        !allowedHosts.has(url.hostname.toLowerCase()) ||
        !PEOPLE_PATH.test(url.pathname)
    ) {
        return false;
    }

    console.log("Running public people Vendors workflow.");

    try {
        await capturePeopleState(page, site, "people-agency");
        await clickVendors(page);
        await capturePeopleState(page, site, "people-vendors");
    } finally {
        await page.goto(pageUrl, {
            waitUntil: "domcontentloaded",
            timeout: 90000
        });
        await waitForPageReady(page, { waitForStableContent: true });
    }

    return true;
}

module.exports = {
    runPeopleVendorsWorkflow
};