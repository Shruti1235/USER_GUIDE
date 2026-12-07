const fs = require("fs");
const path = require("path");
const { extractPageData } = require("../../common/dataExtractor");
const { saveScreenshot } = require("../../common/screenshot");
const { recordPageCapture } = require("../../common/outputManager");
const { getClientWorkflowStateDirectory } = require("./workflowOutput");

const CLIENT_HOST = "asponte-stg.nlproducts.net";
const AWARDS_PATH = /^\/data\/awards\/?$/i;
const KEYWORD = "HT940216C0001";
const FILTER_VALUE = "(38USC1720)";

function isClientAwardsPage(pageUrl) {
    try {
        const url = new URL(pageUrl);
        return url.hostname.toLowerCase() === CLIENT_HOST &&
            AWARDS_PATH.test(url.pathname);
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

async function clickVisible(page, selector, description) {
    const control = await firstVisible(page.locator(selector));
    if (!control) throw new Error(`Could not find visible ${description} (${selector}).`);
    await control.click({ timeout: 10000 });
    return control;
}

async function captureAwardsState(page, site, pageUrl, state) {
    const outputRoot = site.clientOutputConfig?.outputRoot;
    if (!outputRoot) throw new Error("Client Awards workflow output path is missing.");

    const folderPath = getClientWorkflowStateDirectory(
        site, "awards-workflow", state.folder
    );
    const jsonPath = path.join(folderPath, `${state.file}.json`);
    const screenshotPath = path.join(folderPath, "screenshot.png");
    const pageData = await extractPageData(page, {
        excludeSelectors: ["footer", "[role='contentinfo']"]
    });
    pageData.pageInfo.url = pageUrl;
    pageData.captureLabel = `client-awards-${state.file}`;

    let navigationContext;
    if (state.interaction) {
        pageData.interaction = {
            ...state.interaction,
            parentUrl: pageUrl
        };
        navigationContext = { interaction: pageData.interaction };
    } else {
        navigationContext = {
            captureType: "page",
            requestedUrl: pageUrl
        };
    }

    fs.mkdirSync(folderPath, { recursive: true });
    await saveScreenshot(page, screenshotPath, { allowFontFallback: true });
    fs.writeFileSync(jsonPath, JSON.stringify(pageData, null, 2), "utf8");
    recordPageCapture(
        site.navigationTracker,
        pageData,
        { jsonPath, screenshotPath },
        navigationContext
    );
    console.log(`Client Awards ${state.file} capture saved: ${jsonPath}`);
}

async function waitForInitialAwardsData(page) {
    console.log("Client Awards: waiting for populated Awards table before the default capture.");
    const loaded = await page.waitForFunction(() => {
        const pageText = document.body?.innerText || "";
        const resultLine = pageText.match(/Showing\s+[\d,]+\s+to\s+[\d,]+\s+of\s+[\d,]+\s+entries/i)?.[0];
        const rows = Array.from(document.querySelectorAll("table tbody tr"));
        const hasActualDataRow = rows.some(row => {
            if (!row.getClientRects().length) return false;
            if (row.querySelector(".skeleton, .placeholder, .placeholder-glow")) return false;
            const cells = Array.from(row.querySelectorAll("td"));
            const text = cells.map(cell => (cell.innerText || "").replace(/\s+/g, " ").trim())
                .filter(Boolean);
            return text.length > 0 &&
                !text.every(value => /^(loading|processing|no data available|no matching records)$/i.test(value));
        });
        const hasEmptyResult = /no data available|no matching records/i.test(pageText);
        if (!resultLine || (!hasActualDataRow && !hasEmptyResult)) {
            window.__clientAwardsInitialTableStable = null;
            return false;
        }

        const fingerprint = `${resultLine}|${rows.slice(0, 5).map(row => row.innerText).join("|")}`;
        const previous = window.__clientAwardsInitialTableStable;
        if (!previous || previous.fingerprint !== fingerprint) {
            window.__clientAwardsInitialTableStable = { fingerprint, since: Date.now() };
            return false;
        }
        return Date.now() - previous.since >= 750;
    }, undefined, { timeout: 90000, polling: 250 }).then(() => true).catch(() => false);

    if (!loaded) {
        const bodyText = await page.locator("body").innerText().catch(() => "");
        const awardsPageVisible = await page.getByRole("heading", { name: "Awards", exact: true })
            .isVisible().catch(() => false);
        if (!awardsPageVisible ||
            !/Showing\s+[\d,]+\s+to\s+[\d,]+\s+of\s+[\d,]+\s+entries/i.test(bodyText)) {
            throw new Error("Awards results table did not become visible; default capture was not taken.");
        }
        console.warn("Client Awards results are visible but did not report a stable state within 90 seconds; capturing the rendered page.");
        await page.waitForTimeout(1000);
        return;
    }
    await page.waitForTimeout(500);
    console.log("Client Awards: Awards table data is loaded.");
}

async function waitForKeywordResults(page) {
    // Wait for the result table to become idle where possible. The Awards
    // page's DataTables indicator can remain detectable after the visible
    // results have updated, so this is a best-effort wait and must never block
    // saving the state produced by Apply.
    const settled = await page.waitForFunction(target => {
        const table = document.querySelector("#listView table#DataTables_Table_0");
        if (!table || !table.getClientRects().length) return false;
        const input = document.querySelector("#awardsList-keyword");
        if (!input || input.value !== target) return false;

        const processing = Array.from(document.querySelectorAll(
            "#listView .dataTables_processing, #listView [id$='_processing']"
        )).some(element => {
            const style = window.getComputedStyle(element);
            return style.display !== "none" && style.visibility !== "hidden" &&
                style.opacity !== "0" && element.getClientRects().length > 0;
        });
        return !processing;
    }, KEYWORD, { timeout: 10000, polling: 200 }).then(() => true).catch(() => false);

    if (!settled) {
        console.warn("Client Awards results did not report idle before timeout; capturing the rendered state after Apply.");
        await page.waitForTimeout(1000);
        return;
    }
    await page.waitForTimeout(500);
}

async function selectFirstCategory(page) {
    const categorySelect = page.locator("#awardsListfieldDropdownList1");
    await categorySelect.waitFor({ state: "attached", timeout: 10000 });
    const options = await categorySelect.locator("option").evaluateAll(items =>
        items.map(option => ({
            label: option.textContent.replace(/\s+/g, " ").trim(),
            value: option.value
        }))
    );
    const firstOption = options.find(option => option.value && option.label &&
        !/^(select|choose|--+|\[any\])$/i.test(option.label));
    if (!firstOption) throw new Error("No selectable Awards filter Category option was available.");
    await categorySelect.selectOption(firstOption.value, { timeout: 10000 });
    return firstOption.label;
}

async function findValueDropdown(page) {
    // In the Client Awards UI the Value field is rendered as a Select2 control;
    // its backing select is added dynamically after Category is selected.
    const valueLabels = page.getByText("Value", { exact: true });
    for (let index = 0; index < await valueLabels.count(); index++) {
        const label = valueLabels.nth(index);
        const localBlocks = [
            label.locator("xpath=.."),
            label.locator("xpath=following-sibling::*[1]")
        ];
        for (const block of localBlocks) {
            const localControls = block.locator(
                ".select2-selection, [role='combobox'], select, input"
            );
            for (let controlIndex = 0; controlIndex < await localControls.count(); controlIndex++) {
                const candidate = localControls.nth(controlIndex);
                if (!await candidate.isVisible().catch(() => false)) continue;
                const labelledBy = await candidate.getAttribute("aria-labelledby") || "";
                if (/awardsListfieldDropdownList1-container/i.test(labelledBy)) continue;
                return candidate;
            }
        }
    }

    const selections = page.locator(
        "#awardsList_filtersection .select2-selection, #awardsList_filtersection [role='combobox']"
    );
    for (let index = 0; index < await selections.count(); index++) {
        const candidate = selections.nth(index);
        if (!await candidate.isVisible().catch(() => false)) continue;
        const labelledBy = await candidate.getAttribute("aria-labelledby") || "";
        const id = await candidate.getAttribute("id") || "";
        if (/awardsListfieldDropdownList1-container/i.test(labelledBy) ||
            /awardsListfieldDropdownList1-container/i.test(id)) continue;
        return candidate;
    }

    return null;
}

async function clickValueFieldFromLabel(page) {
    const label = await firstVisible(page.getByText("Value", { exact: true }));
    if (!label) return false;
    const labelBox = await label.boundingBox();
    if (!labelBox) return false;

    const candidates = page.locator(
        ".select2-selection, [role='combobox'], [aria-haspopup], input, button"
    );
    let nearest = null;
    let nearestDistance = Infinity;
    for (let index = 0; index < await candidates.count(); index++) {
        const candidate = candidates.nth(index);
        if (!await candidate.isVisible().catch(() => false)) continue;
        const candidateBox = await candidate.boundingBox();
        if (!candidateBox || candidateBox.width < 40 || candidateBox.height < 12) continue;
        if (candidateBox.x < labelBox.x - 15 ||
            candidateBox.y < labelBox.y + labelBox.height - 2 ||
            candidateBox.y > labelBox.y + labelBox.height + 100) continue;
        const distance = candidateBox.y - (labelBox.y + labelBox.height);
        if (distance < nearestDistance) {
            nearest = candidate;
            nearestDistance = distance;
        }
    }
    if (nearest) {
        await nearest.click({ timeout: 5000 });
        return true;
    }

    // The field is directly below its visible Value label in the Awards
    // filter row. Use the label's measured position as a final fallback for
    // portal builds that render the field as an unlabelled custom div.
    await page.mouse.click(
        Math.min(labelBox.x + 100, page.viewportSize()?.width - 10 || labelBox.x + 100),
        labelBox.y + labelBox.height + 20
    );
    return true;
}

async function selectAwardsFilterValue(page) {
    // Choosing the Category triggers creation/population of the Value widget.
    // Poll for it instead of inspecting the DOM only once immediately after
    // the Category change event.
    let openOptions = page.locator(
        ".select2-container--open .select2-results__option--selectable"
    );
    let optionAlreadyOpen = await firstVisible(openOptions);
    let control = null;
    if (!optionAlreadyOpen) {
        const deadline = Date.now() + 10000;
        while (!control && Date.now() < deadline) {
            control = await findValueDropdown(page);
            if (!control) await page.waitForTimeout(250);
        }
        if (control) {
            await control.click({ timeout: 10000 });
        } else {
            const clicked = await clickValueFieldFromLabel(page);
            if (!clicked) throw new Error("Could not find the visible Awards filter Value dropdown or its Value label.");
        }
    }

    const options = page.locator(
        ".select2-container--open .select2-results__option, .select2-results__option"
    );
    await page.waitForFunction(preferred =>
        Array.from(document.querySelectorAll(".select2-results__option")).some(option => {
            const text = (option.innerText || "").replace(/\s+/g, " ").trim();
            const style = window.getComputedStyle(option);
            return text && !/^(searching|loading|no results)/i.test(text) &&
                option.getAttribute("aria-disabled") !== "true" &&
                style.display !== "none" && style.visibility !== "hidden" &&
                option.getClientRects().length > 0;
        }), FILTER_VALUE, { timeout: 15000, polling: 200 });

    let selectedOption = null;
    for (let index = 0; index < await options.count(); index++) {
        const option = options.nth(index);
        const label = (await option.innerText()).replace(/\s+/g, " ").trim();
        if (label === FILTER_VALUE && await option.isVisible().catch(() => false) &&
            await option.getAttribute("aria-disabled") !== "true") {
            selectedOption = option;
            break;
        }
    }
    if (!selectedOption) {
        for (let index = 0; index < await options.count(); index++) {
            const option = options.nth(index);
            const label = (await option.innerText()).replace(/\s+/g, " ").trim();
            if (label && !/^(searching|loading|no results)/i.test(label) &&
                await option.isVisible().catch(() => false) &&
                await option.getAttribute("aria-disabled") !== "true") {
                selectedOption = option;
                break;
            }
        }
    }
    if (!selectedOption) throw new Error("The Awards Value dropdown had no selectable option.");
    const value = (await selectedOption.innerText()).replace(/\s+/g, " ").trim();
    await selectedOption.click({ timeout: 10000 });
    return value;
}

async function waitForFilterResults(page) {
    const settled = await page.waitForFunction(() => {
        const table = document.querySelector("#listView table#DataTables_Table_0");
        if (!table || !table.getClientRects().length) return false;
        const processing = Array.from(document.querySelectorAll(
            "#listView .dataTables_processing, #listView [id$='_processing']"
        )).some(element => {
            const style = window.getComputedStyle(element);
            return style.display !== "none" && style.visibility !== "hidden" &&
                style.opacity !== "0" && element.getClientRects().length > 0;
        });
        if (processing) {
            window.__clientAwardsFilterStable = null;
            return false;
        }
        const info = document.querySelector("#listView .table-info-display");
        const fingerprint = `${table.innerHTML}|${info?.innerText || ""}`;
        const previous = window.__clientAwardsFilterStable;
        if (!previous || previous.fingerprint !== fingerprint) {
            window.__clientAwardsFilterStable = { fingerprint, since: Date.now() };
            return false;
        }
        return Date.now() - previous.since >= 800;
    }, undefined, { timeout: 15000, polling: 200 }).then(() => true).catch(() => false);
    if (!settled) {
        console.warn("Client Awards filter results did not fully settle before timeout; capturing the rendered state after Apply Filter.");
        await page.waitForTimeout(1500);
        return;
    }
    await page.waitForTimeout(500);
}

async function applyKeywordSearch(page) {
    await clickVisible(page, "#awardsList-Keyword-tab", 'the "Keyword" tab');

    const condition = await firstVisible(page.locator("#dropdownMenuButton"));
    if (!condition) throw new Error('Could not find the Keyword condition dropdown.');
    await condition.click({ timeout: 10000 });

    const containsOption = await firstVisible(
        page.locator(".dropdown-menu.show .dropdown-item")
            .filter({ hasText: /^Contains$/i })
    );
    if (!containsOption) throw new Error('Could not find the "Contains" condition option.');
    await containsOption.click({ timeout: 10000 });

    const keywordInput = page.locator("#awardsList-keyword");
    await keywordInput.waitFor({ state: "visible", timeout: 10000 });
    await keywordInput.fill(KEYWORD);

    await clickVisible(page, "#awardsListKeywordApply", 'the Keyword "Apply" button');
    await waitForKeywordResults(page);
}

async function captureSaveFilterDialog(page, site, pageUrl, state) {
    const openButton = page.locator("#awardsList-saveFilterSubmitBtn");
    await openButton.waitFor({ state: "visible", timeout: 10000 });
    await page.waitForFunction(() => {
        const button = document.querySelector("#awardsList-saveFilterSubmitBtn");
        return button && !button.disabled;
    }, undefined, { timeout: 10000, polling: 200 });
    await clickVisible(page, "#awardsList-saveFilterSubmitBtn", 'the "Save Filter" button');
    await page.locator("#awardsList-saveFilterName").waitFor({
        state: "visible",
        timeout: 10000
    });
    await page.waitForTimeout(300);
    await captureAwardsState(page, site, pageUrl, state);

    const closeButton = page.locator(
        '#awardsList-SaveFilterCenter button.close[aria-label="Close"]'
    );
    await closeButton.waitFor({ state: "visible", timeout: 10000 });
    // The modal backdrop/dialog overlays this X in the portal's layout, so a
    // normal pointer click is repeatedly intercepted even though the button
    // is visible. Force-click the exact close control without submitting it.
    await closeButton.click({ timeout: 5000, force: true });
    await page.locator("#awardsList-saveFilterName").waitFor({
        state: "hidden",
        timeout: 10000
    });
}

async function applyAwardsFilter(page, site, pageUrl, saveState) {
    await clickVisible(page, "#awardsList-Filter-tab", 'the "Filter" tab');
    const category = await selectFirstCategory(page);
    const value = await selectAwardsFilterValue(page);
    saveState.interaction.label = `Save Filter dialog; Category ${category}; Value ${value}`;
    await captureSaveFilterDialog(page, site, pageUrl, saveState);

    // Save Filter opens a modal and clicking its close control also dismisses
    // the still-open multi-select menu that otherwise intercepts Apply Filter.
    const applyButton = await firstVisible(page.locator("#awardsList-apply-filter"));
    if (!applyButton) throw new Error('Could not find the "Apply Filter" button.');
    try {
        await applyButton.click({ timeout: 5000 });
    } catch {
        console.warn("Client Awards Apply Filter click was covered by a Select2 popup; clicking the visible Apply Filter control directly.");
        await applyButton.click({ timeout: 5000, force: true });
    }
    await waitForFilterResults(page);
    return { category, value };
}

async function openExportAndCapture(page, site, pageUrl, state) {
    await clickVisible(page, "#awardsList-export", 'the "Export" button');
    await page.locator("#awardsList-export-start-btn").waitFor({
        state: "visible",
        timeout: 10000
    });
    await page.waitForTimeout(300);
    await captureAwardsState(page, site, pageUrl, state);
    await clickVisible(page, "#awardsList-export-cancel", 'the Export "Cancel" button');
    await page.locator("#awardsList-export-start-btn").waitFor({
        state: "hidden",
        timeout: 10000
    });
}

async function addClause(page) {
    const clauses = page.locator('input[id^="awardsList-checkbox"]');
    const previousCount = await clauses.count();
    await clickVisible(page, "#awardsList-add-filter-btn", 'the "Add Clause" button');
    await page.waitForFunction(previous =>
        document.querySelectorAll('input[id^="awardsList-checkbox"]').length > previous,
    previousCount, { timeout: 15000, polling: 250 });
    await page.locator('input[id^="awardsList-checkbox"]').nth(previousCount)
        .waitFor({ state: "visible", timeout: 5000 });
}

async function runClientAwardsWorkflow({ page, site, pageUrl }) {
    if (!isClientAwardsPage(pageUrl) || site.clientAwardsWorkflowAttempted) return false;
    site.clientAwardsWorkflowAttempted = true;

    const states = [
        {
            folder: "001-award",
            file: "award"
        },
        {
            folder: "002-export",
            file: "export",
            interaction: { type: "export-panel", label: "Open Export panel" }
        },
        {
            folder: "003-keyword",
            file: "keyword",
            interaction: { type: "keyword-search", label: `Contains ${KEYWORD}` }
        },
        {
            folder: "004-save-filter",
            file: "save-filter",
            interaction: { type: "save-filter-dialog", label: "Open Save Filter dialog" }
        },
        {
            folder: "005-filter",
            file: "filter",
            interaction: { type: "filter", label: `Category Vehicle; Value ${FILTER_VALUE}` }
        },
        {
            folder: "006-add-clause",
            file: "add-clause",
            interaction: { type: "filter", label: "Add Clause" }
        }
    ];

    try {
        console.log("Client Awards: capturing default state.");
        await waitForInitialAwardsData(page);
        await captureAwardsState(page, site, pageUrl, states[0]);
        site.clientAwardsWorkflowCaptured = true;
    } catch (error) {
        site.clientAwardsWorkflowCaptureFailed = true;
        console.error(`Client Awards default capture failed: ${error.message}`);
        return false;
    }

    try {
        console.log("Client Awards: opening Export and capturing its panel.");
        await openExportAndCapture(page, site, pageUrl, states[1]);
    } catch (error) {
        console.warn(`Client Awards Export step failed; continuing: ${error.message}`);
    }

    try {
        console.log("Client Awards: applying Keyword search.");
        await applyKeywordSearch(page);
        await captureAwardsState(page, site, pageUrl, states[2]);
    } catch (error) {
        console.warn(`Client Awards Keyword step failed; continuing: ${error.message}`);
    }

    try {
        console.log("Client Awards: selecting the first Category and Value options, then applying the filter.");
        const selection = await applyAwardsFilter(page, site, pageUrl, states[3]);
        states[4].interaction.label =
            `Category ${selection.category}; Value ${selection.value}`;
        await captureAwardsState(page, site, pageUrl, states[4]);
    } catch (error) {
        console.warn(`Client Awards Filter step failed; continuing: ${error.message}`);
    }

    try {
        console.log("Client Awards: adding a filter clause and capturing its state.");
        await addClause(page);
        await captureAwardsState(page, site, pageUrl, states[5]);
    } catch (error) {
        console.warn(`Client Awards Add Clause step failed; continuing: ${error.message}`);
    }

    try {
        await page.goto(pageUrl, { waitUntil: "domcontentloaded", timeout: 60000 });
        await page.locator("#awardsList-Keyword-tab").waitFor({
            state: "visible",
            timeout: 20000
        });
    } catch (error) {
        console.warn(`Client Awards page could not be restored after workflow: ${error.message}`);
    }
    return true;
}

module.exports = {
    isClientAwardsPage,
    runClientAwardsWorkflow
};
