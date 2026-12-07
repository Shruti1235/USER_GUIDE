const fs = require("fs");
const path = require("path");
const { extractPageData } = require("../../common/dataExtractor");
const { recordPageCapture } = require("../../common/outputManager");
const { getClientWorkflowStateDirectory } = require("./workflowOutput");

const CLIENT_HOST = "asponte-stg.nlproducts.net";
const LISTING_PAGES = {
    "/procurement-notices": {
        key: "procurementNotices",
        title: "Procurement Notices",
        workflow: "procurement-notices-workflow",
        captureSaved: false
    },
    "/sam.gov-leads": {
        key: "samGovLeads",
        title: "SAM.GOV Leads",
        workflow: "sam-gov-leads-workflow",
        captureSaved: true
    },
    "/recompetes": {
        key: "recompetes",
        title: "Recompetes",
        workflow: "recompetes-workflow",
        captureSaved: false
    }
};

function getClientLeadListingPage(pageUrl) {
    try {
        const url = new URL(pageUrl);
        if (url.hostname.toLowerCase() !== CLIENT_HOST) return null;
        return LISTING_PAGES[url.pathname.replace(/\/+$/, "").toLowerCase()] || null;
    } catch {
        return null;
    }
}

function isClientLeadListingPage(pageUrl) {
    return Boolean(getClientLeadListingPage(pageUrl));
}

async function firstVisible(locator) {
    for (let index = 0; index < await locator.count(); index++) {
        const candidate = locator.nth(index);
        if (await candidate.isVisible().catch(() => false)) return candidate;
    }
    return null;
}

async function captureState(page, site, pageUrl, config, state) {
    const outputRoot = site.clientOutputConfig?.outputRoot;
    if (!outputRoot) throw new Error(`Client ${config.title} output path is missing.`);

    const folderPath = getClientWorkflowStateDirectory(site, config.workflow, state.folder);
    const jsonPath = path.join(folderPath, `${state.file}.json`);
    const screenshotPath = path.join(folderPath, "screenshot.png");
    const pageData = await extractPageData(page, {
        excludeSelectors: ["footer", "[role='contentinfo']"]
    });
    pageData.pageInfo.url = pageUrl;
    pageData.captureLabel = `client-${config.key}-${state.file}`;
    if (state.interaction) {
        pageData.interaction = { ...state.interaction, parentUrl: pageUrl };
    }

    fs.mkdirSync(folderPath, { recursive: true });
    await page.screenshot({
        path: screenshotPath,
        fullPage: state.fullPage !== false,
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
    console.log(`Client ${config.title} ${state.file} capture saved: ${jsonPath}`);
}

async function waitForPageReady(page, config) {
    await page.getByRole("heading", { name: config.title, exact: true }).waitFor({
        state: "visible",
        timeout: 30000
    });
    await page.locator(
        ".main-section-area.find-nurture .tab-pane.active.show #filter-container"
    ).waitFor({ state: "visible", timeout: 30000 });
    await page.waitForFunction(() =>
        /Found\s+[\d,]+\s+Results|No leads match your current filters/i.test(
            document.body?.innerText || ""
        ),
    undefined, { timeout: 45000, polling: 250 });
    await page.waitForTimeout(700);
}

async function waitAfterClear(page, previousText) {
    const settled = await page.waitForFunction(previous => {
        const text = (document.body?.innerText || "").replace(/\s+/g, " ");
        const resultLine = text.match(/Found\s+[\d,]+\s+Results/i)?.[0] ||
            text.match(/No leads match your current filters/i)?.[0];
        if (!resultLine) return false;
        const fingerprint = `${resultLine}|${text}`;
        const prior = window.__clientLeadListingClearStable;
        if (!prior || prior.fingerprint !== fingerprint) {
            window.__clientLeadListingClearStable = {
                fingerprint, since: Date.now(), changed: text !== previous
            };
            return false;
        }
        return prior.changed && Date.now() - prior.since >= 1000;
    }, previousText, { timeout: 20000, polling: 250 }).then(() => true).catch(() => false);

    if (!settled) {
        console.warn("Client lead listing results did not report a stable change after Clear; capturing the rendered page after waiting.");
        await page.waitForTimeout(1500);
    } else {
        await page.waitForTimeout(400);
    }
}

async function selectSecondSavedOption(page) {
    const savedTab = await firstVisible(page.getByText("Saved", { exact: true }));
    if (!savedTab) throw new Error('Could not find the "Saved" filters tab.');
    await savedTab.click({ timeout: 10000 });

    const dropdown = page.locator(
        '.select2-selection[aria-labelledby="select2-saved-select-container"], ' +
        '.select2-selection[aria-controls="select2-saved-select-container"]'
    );
    await dropdown.waitFor({ state: "visible", timeout: 10000 });
    await dropdown.click({ timeout: 10000 });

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

async function runClientLeadListingWorkflow({ page, site, pageUrl }) {
    const config = getClientLeadListingPage(pageUrl);
    if (!config) return false;
    site.clientLeadListingWorkflowsAttempted ||= new Set();
    if (site.clientLeadListingWorkflowsAttempted.has(config.key)) return false;
    site.clientLeadListingWorkflowsAttempted.add(config.key);

    const states = [
        { folder: "001-default", file: "default" },
        {
            folder: "002-clear",
            file: "clear",
            fullPage: false,
            interaction: { type: "clear-filters", label: `Clear ${config.title} filters` }
        }
    ];
    if (config.captureSaved) {
        states.push({
            folder: "003-saved",
            file: "saved",
            interaction: { type: "saved-filter", label: "Select the second Saved filter option" }
        });
    }

    try {
        await waitForPageReady(page, config);
        await captureState(page, site, pageUrl, config, states[0]);
        site.clientLeadListingWorkflowsCaptured ||= new Set();
        site.clientLeadListingWorkflowsCaptured.add(config.key);
    } catch (error) {
        site.clientLeadListingWorkflowsCaptureFailed ||= new Set();
        site.clientLeadListingWorkflowsCaptureFailed.add(config.key);
        console.error(`Client ${config.title} default capture failed: ${error.message}`);
        return false;
    }

    try {
        const clearButton = await firstVisible(
            page.locator(".clear_reset_filter_btns button")
                .filter({ hasText: /^Clear$/i })
        );
        if (!clearButton) throw new Error('Could not find the "Clear" button.');
        const previousText = await page.locator("body").innerText();
        await clearButton.click({ timeout: 10000 });
        await waitAfterClear(page, previousText);
        await captureState(page, site, pageUrl, config, states[1]);
    } catch (error) {
        console.warn(`Client ${config.title} Clear step failed: ${error.message}`);
    }

    if (config.captureSaved) {
        try {
            console.log(`Client ${config.title}: opening Saved and selecting the second option.`);
            const selected = await selectSecondSavedOption(page);
            states[2].interaction.label = `Saved tab; selected second option ${selected}`;
            await captureState(page, site, pageUrl, config, states[2]);
        } catch (error) {
            console.warn(`Client ${config.title} Saved step failed: ${error.message}`);
        }
    }

    try {
        await page.goto(pageUrl, { waitUntil: "domcontentloaded", timeout: 60000 });
        await page.getByRole("heading", { name: config.title, exact: true }).waitFor({
            state: "visible", timeout: 20000
        });
    } catch (error) {
        console.warn(`Client ${config.title} page could not be restored after workflow: ${error.message}`);
    }
    return true;
}

module.exports = {
    getClientLeadListingPage,
    isClientLeadListingPage,
    runClientLeadListingWorkflow
};
