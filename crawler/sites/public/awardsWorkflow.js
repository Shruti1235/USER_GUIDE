const fs = require("fs");
const path = require("path");
const { extractPageData } = require("../../common/dataExtractor");
const { saveScreenshot } = require("../../common/screenshot");
const { recordPageCapture } = require("../../common/outputManager");

const AWARDS_PATH = /^\/data\/awards\/?$/i;
const DEPARTMENT_OF_DEFENSE_INFO =
    '.web-info-circle.infoIconModal' +
    '[data-orgkey="100000000"]' +
    '[data-name="Department Of Defense"]';

async function firstVisible(locator) {
    for (let index = 0; index < await locator.count(); index++) {
        const candidate = locator.nth(index);
        if (await candidate.isVisible()) {
            return candidate;
        }
    }
    return null;
}

async function captureAwardsState(page, site, stateName, options = {}) {
    const pageData = await extractPageData(page, {
        ...options
    });
    pageData.captureLabel = `awards-${stateName}`;

    const output = site.publicOutputConfig;
    if (!output?.outputRoot) {
        throw new Error("Public awards workflow output configuration is missing.");
    }

    const prefix = String(site.currentWorkflowPageNumber || 24).padStart(3, "0");
    const workflowFolderName = `${prefix}-awards-workflow`;
    site.lastWorkflowFolderName = workflowFolderName;

    const stateFolder = path.join(
        output.outputRoot,
        "public",
        "pages",
        workflowFolderName,
        stateName
    );
    fs.mkdirSync(stateFolder, { recursive: true });

    const jsonPath = path.join(stateFolder, `${stateName}.json`);
    const screenshotPath = path.join(stateFolder, "screenshot.png");
    const interaction = stateName === "awards-disclaimer"
        ? {
            type: "modal",
            label: "Department Of Defense disclaimer",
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
        await saveScreenshot(
            page,
            screenshotPath,
            { allowFontFallback: true }
        );
    }
}

async function runAwardsWorkflow({ page, site, pageUrl }) {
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
        !AWARDS_PATH.test(url.pathname)
    ) {
        return false;
    }

    console.log("Running public Awards workflow.");
    await captureAwardsState(page, site, "awards");

    const disclaimerIcon = await firstVisible(
        page.locator(DEPARTMENT_OF_DEFENSE_INFO)
    );
    if (!disclaimerIcon) {
        console.warn(
            "Public awards workflow: Department Of Defense disclaimer icon not visible; keeping base awards state only."
        );
        return true;
    }

    await disclaimerIcon.click();
    const modal = page.locator("#hirarchyDetails");
    await modal.waitFor({ state: "visible", timeout: 15000 });
    await page.waitForFunction(() => {
        const currentModal = document.querySelector("#hirarchyDetails");
        return Boolean(
            currentModal &&
            currentModal.classList.contains("show") &&
            currentModal.innerText.trim()
        );
    }, null, { timeout: 15000, polling: 250 });

    await captureAwardsState(page, site, "awards-disclaimer", {
        topmostLayerOnly: true
    });

    return true;
}

module.exports = {
    runAwardsWorkflow
};