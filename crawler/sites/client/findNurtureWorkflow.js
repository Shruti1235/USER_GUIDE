const fs = require("fs");
const path = require("path");
const { extractPageData } = require("../../common/dataExtractor");
const { recordPageCapture } = require("../../common/outputManager");
const { getClientWorkflowStateDirectory } = require("./workflowOutput");

const CLIENT_HOST = "asponte-stg.nlproducts.net";
const FIND_NURTURE_PATH = /^\/find-and-nurture\/?$/i;

function isClientFindNurturePage(pageUrl) {
    try {
        const url = new URL(pageUrl);
        return url.hostname.toLowerCase() === CLIENT_HOST &&
            FIND_NURTURE_PATH.test(url.pathname);
    } catch {
        return false;
    }
}

async function firstVisible(locator) {
    for (let index = 0; index < await locator.count(); index++) {
        const candidate = locator.nth(index);
        if (await candidate.isVisible().catch(() => false)) return candidate;
    }
    return null;
}

async function captureFindNurtureState(page, site, pageUrl, state) {
    const outputRoot = site.clientOutputConfig?.outputRoot;
    if (!outputRoot) throw new Error("Client Find and Nurture output path is missing.");

    const folderPath = getClientWorkflowStateDirectory(
        site, "find-and-nurture-workflow", state.folder
    );
    const jsonPath = path.join(folderPath, `${state.file}.json`);
    const screenshotPath = path.join(folderPath, "screenshot.png");
    const pageData = await extractPageData(page, {
        excludeSelectors: ["footer", "[role='contentinfo']"]
    });
    pageData.pageInfo.url = pageUrl;
    pageData.captureLabel = `client-find-and-nurture-${state.file}`;
    if (state.interaction) {
        pageData.interaction = { ...state.interaction, parentUrl: pageUrl };
    }

    fs.mkdirSync(folderPath, { recursive: true });
    // Find and Nurture captures are intentionally full-page. The shared
    // screenshot helper is viewport-only, so use Playwright directly here and
    // keep the full-page behavior isolated to this Client workflow.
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
            : { captureType: "page", requestedUrl: pageUrl }
    );
    console.log(`Client Find and Nurture ${state.file} capture saved: ${jsonPath}`);
}

async function waitForFindNurtureReady(page) {
    await page.getByRole("heading", { name: "Find and Nurture", exact: true }).waitFor({
        state: "visible",
        timeout: 30000
    });
    await page.locator(
        ".main-section-area.find-nurture .tab-pane.active.show #filter-container"
    ).waitFor({
        state: "visible",
        timeout: 30000
    });
    await page.waitForFunction(() =>
        /Found\s+[\d,]+\s+Results/i.test(document.body?.innerText || ""),
    undefined, { timeout: 45000, polling: 250 });
    await page.waitForTimeout(700);
}

async function waitForClearedResults(page, previousText) {
    const settled = await page.waitForFunction(previous => {
        const text = (document.body?.innerText || "").replace(/\s+/g, " ");
        const results = text.match(/Found\s+[\d,]+\s+Results/i)?.[0];
        if (!results) {
            window.__clientFindNurtureClearStable = null;
            return false;
        }

        const fingerprint = `${results}|${text}`;
        const state = window.__clientFindNurtureClearStable;
        if (!state || state.fingerprint !== fingerprint) {
            window.__clientFindNurtureClearStable = {
                fingerprint,
                since: Date.now(),
                changed: text !== previous
            };
            return false;
        }
        return state.changed && Date.now() - state.since >= 1000;
    }, previousText, { timeout: 20000, polling: 250 }).then(() => true).catch(() => false);

    if (!settled) {
        console.warn("Client Find and Nurture results did not show a stable text change after Clear; capturing the rendered page after waiting.");
        await page.waitForTimeout(1500);
    } else {
        await page.waitForTimeout(400);
    }
}

async function selectSecondSavedFilterOption(page) {
    const savedTab = await firstVisible(page.getByText("Saved", { exact: true }));
    if (!savedTab) throw new Error('Could not find the Find and Nurture "Saved" tab.');
    await savedTab.click({ timeout: 10000 });

    const savedDropdown = page.locator(
        '.select2-selection[aria-labelledby="select2-saved-select-container"], ' +
        '.select2-selection[aria-controls="select2-saved-select-container"]'
    );
    await savedDropdown.waitFor({ state: "visible", timeout: 10000 });
    await savedDropdown.click({ timeout: 10000 });

    const options = page.locator(".select2-container--open .select2-results__option");
    await page.waitForFunction(() =>
        Array.from(document.querySelectorAll(
            ".select2-container--open .select2-results__option"
        )).filter(option => {
            const text = (option.innerText || "").replace(/\s+/g, " ").trim();
            const style = window.getComputedStyle(option);
            return text && !/^(loading|searching|no results)/i.test(text) &&
                style.display !== "none" && style.visibility !== "hidden" &&
                option.getClientRects().length > 0;
        }).length >= 2,
    undefined, { timeout: 15000, polling: 200 });

    const visibleOptions = [];
    for (let index = 0; index < await options.count(); index++) {
        const option = options.nth(index);
        const label = (await option.innerText()).replace(/\s+/g, " ").trim();
        if (label && !/^(loading|searching|no results)/i.test(label) &&
            await option.isVisible().catch(() => false)) {
            visibleOptions.push({ option, label });
        }
    }
    const second = visibleOptions[1];
    if (!second || await second.option.getAttribute("aria-disabled") === "true") {
        throw new Error("The second displayed Saved filters option is unavailable.");
    }
    await second.option.click({ timeout: 10000 });
    await page.waitForTimeout(500);
    return second.label;
}

async function runClientFindNurtureWorkflow({ page, site, pageUrl }) {
    if (!isClientFindNurturePage(pageUrl) || site.clientFindNurtureWorkflowAttempted) {
        return false;
    }
    site.clientFindNurtureWorkflowAttempted = true;

    const states = [
        { folder: "001-default", file: "default" },
        {
            folder: "002-clear",
            file: "clear",
            interaction: { type: "clear-filters", label: "Clear Find and Nurture filters" }
        },
        {
            folder: "003-saved",
            file: "saved",
            interaction: { type: "saved-filter", label: "Select the second Saved filter option" }
        }
    ];

    try {
        await waitForFindNurtureReady(page);
        await captureFindNurtureState(page, site, pageUrl, states[0]);
        site.clientFindNurtureWorkflowCaptured = true;
    } catch (error) {
        site.clientFindNurtureWorkflowCaptureFailed = true;
        console.error(`Client Find and Nurture default capture failed: ${error.message}`);
        return false;
    }

    try {
        const clearButton = await firstVisible(
            page.locator(".clear_reset_filter_btns button")
                .filter({ hasText: /^Clear$/i })
        );
        if (!clearButton) throw new Error('Could not find the Find and Nurture "Clear" button.');
        const previousText = await page.locator("body").innerText();
        await clearButton.click({ timeout: 10000 });
        await waitForClearedResults(page, previousText);
        await captureFindNurtureState(page, site, pageUrl, states[1]);
    } catch (error) {
        console.warn(`Client Find and Nurture Clear step failed: ${error.message}`);
    }

    try {
        console.log("Client Find and Nurture: opening Saved and selecting the second option.");
        const selected = await selectSecondSavedFilterOption(page);
        states[2].interaction.label = `Saved tab; selected second option ${selected}`;
        await captureFindNurtureState(page, site, pageUrl, states[2]);
    } catch (error) {
        console.warn(`Client Find and Nurture Saved step failed: ${error.message}`);
    }

    try {
        await page.goto(pageUrl, { waitUntil: "domcontentloaded", timeout: 60000 });
        await page.getByRole("heading", { name: "Find and Nurture", exact: true }).waitFor({
            state: "visible",
            timeout: 20000
        });
    } catch (error) {
        console.warn(`Client Find and Nurture page could not be restored after workflow: ${error.message}`);
    }

    return true;
}

module.exports = {
    isClientFindNurturePage,
    runClientFindNurtureWorkflow
};
