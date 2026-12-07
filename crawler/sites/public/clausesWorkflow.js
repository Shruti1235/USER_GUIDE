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

const CLAUSES_PATH = /^\/data\/clauses\/?$/i;

async function firstVisible(locator) {
    const count = await locator.count();
    for (let index = 0; index < count; index++) {
        const candidate = locator.nth(index);
        if (await candidate.isVisible()) {
            return candidate;
        }
    }
    return null;
}

async function clickButton(page, name, fallbackText = name) {
    const button = await firstVisible(
        page.getByRole("button", { name, exact: true })
    );
    if (button) {
        await button.click();
        return;
    }

    const text = await firstVisible(
        page.getByText(fallbackText, { exact: true })
    );
    if (text) {
        await text.click();
        return;
    }

    throw new Error(`Public clauses workflow could not find "${fallbackText}".`);
}

async function captureWorkflowState(page, site, captureLabel) {
    await waitForPageReady(page, { waitForStableContent: true });
    const pageData = await extractPageData(page, {
        excludeSelectors: ["footer", "[role='contentinfo']"]
    });
    pageData.captureLabel = captureLabel;

    const output = site.publicOutputConfig;
    if (!output?.outputRoot) {
        throw new Error(
            "Public clauses workflow output configuration is missing."
        );
    }

    const workflowStates = {
        "clauses-filter-applied": {
            folder: "clause-library-filter",
            file: "clause-library-filter"
        },
        "clauses-add-filter-applied": {
            folder: "add-filter",
            file: "add-filter"
        },
        "clauses-keyword-filtered": {
            folder: "clause-library-keyword-filter",
            file: "clause-library-keyword-filter"
        }
    };
    const workflowState = workflowStates[captureLabel] || {
        folder: captureLabel,
        file: captureLabel
    };
    const prefix = String(site.currentWorkflowPageNumber || 31).padStart(3, "0");
    const stateFolder = path.join(
        output.outputRoot,
        "public",
        "pages",
        `${prefix}-clause-library-workflow`,
        workflowState.folder
    );
    const jsonPath = path.join(stateFolder, `${workflowState.file}.json`);
    const screenshotPath = path.join(stateFolder, "screenshot.png");

    fs.mkdirSync(stateFolder, { recursive: true });
    const interaction = {
        type: "filter",
        label: captureLabel,
        parentUrl: pageData.pageInfo.url
    };
    pageData.interaction = interaction;
    recordPageCapture(
        site.navigationTracker,
        pageData,
        {
            jsonPath,
            screenshotPath: output.saveScreenshots ? screenshotPath : null
        },
        { interaction }
    );
    fs.writeFileSync(jsonPath, JSON.stringify(pageData, null, 2), "utf8");
    console.log(`JSON saved: ${jsonPath}`);

    if (output.saveScreenshots) {
        await saveScreenshot(page, screenshotPath, {
            allowFontFallback: true
        });
    }
}

async function applyClauseKeywordSearch(page) {
    const modeButton = page.locator("#dropdownMenuButton");
    await modeButton.waitFor({ state: "visible", timeout: 15000 });
    await modeButton.click();

    const startingOption = await firstVisible(
        page.locator(".dropdown-menu.show .dropdown-item")
            .filter({ hasText: /^Starting$/i })
    );
    if (!startingOption) {
        throw new Error(
            'Public clauses workflow could not select the "Starting" keyword mode.'
        );
    }
    await startingOption.click();

    const keywordInput = page.locator("#award-keyword");
    await keywordInput.waitFor({ state: "visible", timeout: 15000 });
    await keywordInput.fill("52.212-5");

    const searchGroup = keywordInput.locator(
        "xpath=ancestor::div[contains(@class, 'input-group')][1]"
    );
    const apply = await firstVisible(
        searchGroup.getByRole("button", { name: "Apply", exact: true })
    );
    if (!apply) {
        throw new Error(
            'Public clauses workflow could not find the keyword "Apply" button.'
        );
    }
    await apply.click();
    await waitForPageReady(page, { waitForStableContent: true });
}

async function runClausesWorkflow({ page, site, pageUrl }) {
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
        !CLAUSES_PATH.test(url.pathname)
    ) {
        return false;
    }

    console.log("Running public clauses-specific crawl workflow.");

    await waitForPageReady(page, { waitForStableContent: true });
    await clickButton(page, "Apply Filter");

    await captureWorkflowState(
        page,
        site,
        "clauses-filter-applied"
    );

    for (let index = 0; index < 2; index++) {
        const addClause = await firstVisible(
            page.getByRole("button", { name: /add clause/i })
        ) || await firstVisible(
            page.getByText("Add Clause", { exact: true })
        );
        if (!addClause) {
            throw new Error(
                'Public clauses workflow could not find the "Add Clause" button.'
            );
        }
        await addClause.click();
    }

    await clickButton(page, "Apply Filter");
    await captureWorkflowState(
        page,
        site,
        "clauses-add-filter-applied"
    );

    await clickButton(page, "Keyword");
    await applyClauseKeywordSearch(page);
    await captureWorkflowState(
        page,
        site,
        "clauses-keyword-filtered"
    );

    await page.goto(pageUrl, {
        waitUntil: "domcontentloaded",
        timeout: 90000
    });
    await waitForPageReady(page, { waitForStableContent: true });

    return true;
}

module.exports = {
    runClausesWorkflow
};