const fs = require("fs");
const path = require("path");
const { extractPageData } = require("../../common/dataExtractor");
const { saveScreenshot } = require("../../common/screenshot");
const { recordPageCapture } = require("../../common/outputManager");

const COMPARE_CLAUSES_PATH = /^\/data\/compare-clauses\/?$/i;
const CLAUSE_INPUT_SELECTOR = "input[role='combobox'].form-control[type='text']";

async function firstVisible(locator) {
    for (let index = 0; index < await locator.count(); index++) {
        const candidate = locator.nth(index);
        if (await candidate.isVisible()) {
            return candidate;
        }
    }
    return null;
}

async function waitForComparePageToSettle(page) {
    try {
        await page.waitForLoadState("networkidle", { timeout: 10000 });
    } catch (error) {
        if (error.name !== "TimeoutError") {
            throw error;
        }
    }

    try {
        await page.waitForFunction(() => {
            const body = document.body;
            if (!body) {
                return false;
            }
            const inputs = Array.from(document.querySelectorAll(
                "input[role='combobox'].form-control[type='text']"
            )).map(input => input.value);
            const signature = [
                body.innerText.replace(/\s+/g, " ").trim(),
                inputs.join("|"),
                document.querySelector("main")?.scrollHeight || 0
            ].join("::");
            const now = Date.now();
            const previous = window.__crawlerCompareClausesState;
            if (!previous || previous.signature !== signature) {
                window.__crawlerCompareClausesState = {
                    signature,
                    since: now
                };
                return false;
            }
            return now - previous.since >= 1000;
        }, null, { timeout: 20000, polling: 250 });
    } catch (error) {
        if (error.name !== "TimeoutError") {
            throw error;
        }
        console.warn(
            "Compare Clauses content did not stabilize before the timeout."
        );
    }
}

async function captureCompareState(page, site, stateName) {
    await waitForComparePageToSettle(page);
    const pageData = await extractPageData(page, {
        excludeSelectors: ["footer", "[role='contentinfo']"]
    });
    pageData.captureLabel = `compare-clauses-${stateName}`;
    if (stateName === "compared-clauses") {
        pageData.selectedClauses = await page.locator(
            CLAUSE_INPUT_SELECTOR
        ).evaluateAll(inputs => inputs.map(input => input.value.trim()));
    }

    const output = site.publicOutputConfig;
    if (!output?.outputRoot) {
        throw new Error(
            "Public Compare Clauses workflow output configuration is missing."
        );
    }

    const prefix = String(site.currentWorkflowPageNumber || 33).padStart(3, "0");
    const stateFolder = path.join(
        output.outputRoot,
        "public",
        "pages",
        `${prefix}-compare-clauses-workflow`,
        stateName
    );
    fs.mkdirSync(stateFolder, { recursive: true });

    const jsonPath = path.join(stateFolder, `${stateName}.json`);
    const screenshotPath = path.join(stateFolder, "screenshot.png");
    const interaction = stateName === "compared-clauses"
        ? {
            type: "workflow-step",
            label: "Compare clauses",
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
            screenshotPath: site.publicOutputConfig.saveScreenshots
                ? screenshotPath
                : null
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

async function chooseClause(page, input, clauseNumber, resultPattern) {
    await input.fill(clauseNumber);

    const controlledListId = await input.getAttribute("aria-controls");
    const controlledOptions = controlledListId &&
        /^[A-Za-z0-9_-]+$/.test(controlledListId)
        ? page.locator(`#${controlledListId} [role='option']`)
        : page.getByRole("option");
    const resultLocators = [
        controlledOptions.filter({ hasText: resultPattern }),
        page.getByRole("option", { name: resultPattern }),
        page.getByText(resultPattern)
    ];
    let result = null;
    for (const locator of resultLocators) {
        try {
            await locator.first().waitFor({ state: "visible", timeout: 15000 });
        } catch (error) {
            if (error.name !== "TimeoutError") {
                throw error;
            }
            continue;
        }
        result = await firstVisible(locator);
        if (result) {
            break;
        }
    }
    if (!result) {
        throw new Error(
            `Compare Clauses workflow could not find result for ${clauseNumber}.`
        );
    }

    await result.click();
}

async function runCompareClausesWorkflow({ page, site, pageUrl }) {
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
        !COMPARE_CLAUSES_PATH.test(url.pathname)
    ) {
        return false;
    }

    console.log("Running public Compare Clauses workflow.");

    await captureCompareState(page, site, "compare-clause");

    const inputs = page.locator(CLAUSE_INPUT_SELECTOR);
    if (await inputs.count() < 2) {
        throw new Error(
            "Compare Clauses workflow could not find its two clause inputs."
        );
    }

    const firstResult = /Basic\s+Jan\s+2025\s+52\.209-6\s+Protecting the Government's Interest When Subcontracting With Contractors Debarred, Suspended, Proposed for Debarment, or Voluntarily Excluded\./i;
    const secondResult = /Basic\s+Jun\s+2020\s+52\.203-12\s+Limitation on Payments to Influence Certain Federal Transactions\./i;

    await chooseClause(page, inputs.nth(0), "52.209-6", firstResult);
    await chooseClause(page, inputs.nth(1), "52.203-12", secondResult);

    const compareButton = page.getByRole("button", {
        name: "Compare",
        exact: true
    });
    await page.waitForFunction(() => {
        const button = Array.from(document.querySelectorAll("button"))
            .find(candidate => candidate.innerText.trim() === "Compare");
        return Boolean(button && !button.disabled);
    }, null, { timeout: 15000, polling: 250 });
    await compareButton.click();
    await captureCompareState(page, site, "compared-clauses");

    return true;
}

module.exports = {
    runCompareClausesWorkflow
};