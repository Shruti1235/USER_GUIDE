const fs = require("fs");
const path = require("path");
const { extractPageData } = require("../../common/dataExtractor");
const { saveScreenshot } = require("../../common/screenshot");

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

    const output = site.publicOutputConfig;
    if (!output?.outputRoot) {
        throw new Error(
            "Public Compare Clauses workflow output configuration is missing."
        );
    }

    const stateFolder = path.join(
        output.outputRoot,
        "public",
        "pages",
        "compare-clauses-workflow",
        stateName
    );
    fs.mkdirSync(stateFolder, { recursive: true });

    const jsonPath = path.join(stateFolder, `${stateName}.json`);
    fs.writeFileSync(jsonPath, JSON.stringify(pageData, null, 2), "utf8");
    console.log(`JSON saved: ${jsonPath}`);

    if (output.saveScreenshots) {
        await saveScreenshot(
            page,
            path.join(stateFolder, `${stateName}.png`),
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
    let result = await firstVisible(
        controlledOptions.filter({ hasText: resultPattern })
    );
    if (!result) {
        result = await firstVisible(
            page.getByRole("option", { name: resultPattern })
        );
    }
    if (!result) {
        result = await firstVisible(page.getByText(resultPattern));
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
        return;
    }

    if (
        url.hostname.toLowerCase() !== "www.nlproducts.net" ||
        !COMPARE_CLAUSES_PATH.test(url.pathname)
    ) {
        return;
    }

    console.log("Running public Compare Clauses workflow.");

    await captureCompareState(page, site, "default");

    const inputs = page.locator(CLAUSE_INPUT_SELECTOR);
    if (await inputs.count() < 2) {
        throw new Error(
            "Compare Clauses workflow could not find its two clause inputs."
        );
    }

    const firstResult = /Basic\s+Jan\s+2025\s+52\.247-69\s+Reporting Requirement for U\.S\.-Flag Air Carriers Regarding Training to Prevent Human Trafficking\./i;
    const secondResult = /Basic\s+Aug\s+2025\s+52\.247-60\s+Guaranteed Shipping Characteristics\./i;

    await chooseClause(page, inputs.nth(0), "52.247-69", firstResult);
    await chooseClause(page, inputs.nth(1), "52.247-60", secondResult);
    await captureCompareState(page, site, "selected-clauses");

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
    await captureCompareState(page, site, "compared");

    await page.getByRole("button", { name: "Reset", exact: true }).click();
    await page.waitForFunction(selector => {
        const values = Array.from(document.querySelectorAll(selector))
            .map(input => input.value.trim());
        return values.length >= 2 && values.every(value => !value);
    }, CLAUSE_INPUT_SELECTOR, { timeout: 15000, polling: 250 });
    await captureCompareState(page, site, "reset");
}

module.exports = {
    runCompareClausesWorkflow
};
