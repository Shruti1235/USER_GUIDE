const fs = require("fs");
const path = require("path");
const {
    extractPageData
} = require("../../common/dataExtractor");
const {
    saveScreenshot,
    waitForPageReady
} = require("../../common/screenshot");

const CLAUSES_PATH = /^\/data\/clauses\/?$/i;
const SOURCE_AGENCY_VALUES = ["FAR", "DFARS", "GSAM", "VAAR"];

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

async function selectNativeOption(
    page,
    label,
    preferredIndex,
    requirePreferredIndex = false
) {
    const selects = page.locator("select");
    const matchingIndexes = await selects.evaluateAll((elements, optionLabel) =>
        elements.map((select, index) => ({
            index,
            hasOption: Array.from(select.options).some(option =>
                option.textContent.trim().toLowerCase() ===
                    optionLabel.toLowerCase()
            )
        })).filter(item => item.hasOption).map(item => item.index),
    label);

    if (matchingIndexes.length === 0) {
        return false;
    }

    if (requirePreferredIndex && matchingIndexes.length <= preferredIndex) {
        return false;
    }

    const selectIndex = matchingIndexes[
        requirePreferredIndex
            ? preferredIndex
            : Math.min(preferredIndex, matchingIndexes.length - 1)
    ];
    await selects.nth(selectIndex).selectOption({ label });
    return true;
}

async function selectFilterCategory(page, label, clauseIndex) {
    const selectedNatively = await selectNativeOption(
        page,
        label,
        clauseIndex,
        true
    );
    if (selectedNatively) {
        return;
    }

    const alreadySelected = clauseIndex > 0
        ? ["Source/Agency"]
        : [];
    const comboboxes = page.getByRole("combobox");
    for (let index = 0; index < await comboboxes.count(); index++) {
        const combobox = comboboxes.nth(index);
        if (!(await combobox.isVisible())) {
            continue;
        }

        const displayedValue = await combobox.evaluate(element =>
            [
                element.value,
                element.innerText,
                element.textContent,
                element.getAttribute("aria-label")
            ].filter(Boolean).join(" ").toLowerCase()
        );
        if (alreadySelected.some(value =>
            displayedValue.includes(value.toLowerCase())
        )) {
            continue;
        }

        await combobox.click();
        const option = await firstVisible(
            page.getByRole("option", { name: label, exact: true })
        );
        if (option) {
            await option.click();
            return;
        }
        await page.keyboard.press("Escape");
    }

    throw new Error(
        `Public clauses workflow could not select category "${label}".`
    );
}

async function findClauseContainer(page, category) {
    const candidates = [];
    const selects = page.locator("select");
    const selectedIndexes = await selects.evaluateAll(
        (elements, categoryLabel) => elements.map((select, index) => ({
            index,
            selectedText: select.selectedOptions[0]?.textContent
                ?.trim()
                .toLowerCase()
        })).filter(item => item.selectedText === categoryLabel.toLowerCase())
            .map(item => item.index),
        category
    );
    selectedIndexes.forEach(index => candidates.push(selects.nth(index)));

    const comboboxes = page.getByRole("combobox");
    for (let index = 0; index < await comboboxes.count(); index++) {
        const combobox = comboboxes.nth(index);
        const displayedValue = await combobox.evaluate(element =>
            [
                element.value,
                element.innerText,
                element.textContent,
                element.getAttribute("aria-label")
            ].filter(Boolean).join(" ").toLowerCase()
        );
        if (displayedValue.includes(category.toLowerCase())) {
            candidates.push(combobox);
        }
    }

    const textMatches = page.getByText(category, { exact: true });
    for (let index = 0; index < await textMatches.count(); index++) {
        const match = textMatches.nth(index);
        if (await match.isVisible()) {
            candidates.push(match);
        }
    }

    for (const candidate of candidates) {
        let container = candidate;
        for (let level = 0; level < 7; level++) {
            if (await container.isVisible()) {
                const controls = container.locator(
                    "select, [role='combobox'], input, button, [role='button']"
                );
                if (await controls.count() >= 2) {
                    return container;
                }
            }
            container = container.locator("xpath=..");
        }
    }

    throw new Error(
        `Public clauses workflow could not locate the "${category}" filter row.`
    );
}

async function selectAllSourceAgencyValues(page) {
    const filterRow = await findClauseContainer(page, "Source/Agency");
    const valueInput = filterRow.locator(
        "input.form-control-inset[role='combobox'], input[role='combobox']"
    ).first();
    const multiSelect = filterRow.locator("select[multiple]").first();
    if (await filterRow.locator("select[multiple]").count()) {
        const values = await multiSelect.locator("option").evaluateAll(
            (options, expectedLabels) => options
                .filter(option =>
                    !option.disabled &&
                    expectedLabels.includes(option.textContent.trim().toUpperCase())
                )
                .map(option => option.value),
            SOURCE_AGENCY_VALUES
        );
        if (values.length !== SOURCE_AGENCY_VALUES.length) {
            throw new Error(
                "Could not find all four Source/Agency values."
            );
        }
        await multiSelect.selectOption(values);
        return;
    }

    if (await valueInput.count() && await valueInput.isVisible()) {
        await valueInput.click();
        const menus = page.locator(
            "[role='listbox']:visible, .select2-results:visible, " +
            ".dropdown-menu:visible"
        );
        const menu = await menus.count() ? menus.last() : null;
        if (menu) {
            const selectAll = await firstVisible(
                menu.getByText(/^select all$/i)
            );
            if (selectAll) {
                await selectAll.click();
                return;
            }

            const checkboxes = menu.getByRole("checkbox");
            if (await checkboxes.count()) {
                for (let index = 0; index < await checkboxes.count(); index++) {
                    const checkbox = checkboxes.nth(index);
                    if (await checkbox.isVisible()) {
                        if (!(await checkbox.isChecked())) {
                            await checkbox.check();
                        }
                    }
                }
                return;
            }

            let matchedValues = 0;
            for (const value of SOURCE_AGENCY_VALUES) {
                const option = await firstVisible(
                    menu.getByRole("option", { name: value, exact: true })
                ) || await firstVisible(menu.getByText(value, { exact: true }));
                if (option) {
                    matchedValues++;
                    if (await option.getAttribute("aria-selected") !== "true") {
                        await option.click();
                    }
                }
            }
            if (matchedValues) {
                return;
            }
        }
        await page.keyboard.press("Escape");
    }

    throw new Error(
        'Public clauses workflow could not find the four Source/Agency values.'
    );
}

async function selectBasicAlternateValue(page) {
    const filterRow = await findClauseContainer(page, "Alternate");
    const selects = filterRow.locator("select");
    const nativeIndexes = await selects.evaluateAll(elements =>
        elements.map((select, index) => ({
            index,
            hasBasic: Array.from(select.options).some(option =>
                option.textContent.trim().toLowerCase() === "basic"
            )
        })).filter(item => item.hasBasic).map(item => item.index)
    );
    if (nativeIndexes.length) {
        await selects.nth(nativeIndexes[0]).selectOption({ label: "Basic" });
        return;
    }

    const comboboxes = filterRow.getByRole("combobox");
    for (let index = 0; index < await comboboxes.count(); index++) {
        const combobox = comboboxes.nth(index);
        if (!(await combobox.isVisible())) {
            continue;
        }

        await combobox.click();
        const option = await firstVisible(
            page.getByRole("option", { name: "Basic", exact: true })
        );
        if (option) {
            await option.click();
            return;
        }
        await page.keyboard.press("Escape");
    }

    const basic = await firstVisible(page.getByText("Basic", { exact: true }));
    if (basic) {
        await basic.click();
        return;
    }

    throw new Error(
        'Public clauses workflow could not select the "Basic" Alternate value.'
    );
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
        "clauses-default-opened": {
            folder: "default",
            file: "clauses-filter"
        },
        "clauses-source-agency-alternate-basic": {
            folder: "filter",
            file: "filter"
        },
        "clauses-keyword": {
            folder: "keyword",
            file: "031"
        },
        "clauses-keyword-filtered": {
            folder: "keyword-filtered",
            file: "keyword-filtered"
        }
    };
    const workflowState = workflowStates[captureLabel] || {
        folder: captureLabel,
        file: captureLabel
    };
    const stateFolder = path.join(
        output.outputRoot,
        "public",
        "pages",
        "clauses-workflow",
        "031",
        workflowState.folder
    );
    const jsonPath = path.join(stateFolder, `${workflowState.file}.json`);
    const screenshotPath = path.join(stateFolder, `${workflowState.file}.png`);

    fs.mkdirSync(stateFolder, { recursive: true });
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
    await keywordInput.fill("52.209-6");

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

async function clickFirstTableExpandButton(page) {
    const tableRow = page
        .locator("#listView table#DataTables_Table_0 tbody tr")
        .first();
    if (!(await tableRow.count())) {
        throw new Error(
            "Public clauses workflow could not find the first table row."
        );
    }

    const plusButton = await firstVisible(
        tableRow.getByText("+", { exact: true })
    );
    if (plusButton) {
        await plusButton.click();
        return;
    }

    const button = await firstVisible(tableRow.locator(
        "button[aria-label*='expand' i], button[title*='expand' i], " +
        "[role='button'][aria-label*='expand' i]"
    ));
    if (button) {
        await button.click();
        return;
    }

    throw new Error(
        "Public clauses workflow could not find the first row's expand button."
    );
}

async function runClausesWorkflow({ page, site, pageUrl }) {
    let url;
    try {
        url = new URL(pageUrl);
    } catch {
        return;
    }

    if (
        url.hostname.toLowerCase() !== "www.nlproducts.net" ||
        !CLAUSES_PATH.test(url.pathname)
    ) {
        return;
    }

    console.log("Running public clauses-specific crawl workflow.");

    const addClauseControl = page.getByRole("button", {
        name: /add clause/i
    }).first();
    if (!await addClauseControl.isVisible().catch(() => false)) {
        await clickButton(page, "Filter");
    }
    await addClauseControl.waitFor({
        state: "visible",
        timeout: 15000
    });

    const addClause = await firstVisible(
        page.getByRole("button", { name: /add clause/i })
    );
    if (!addClause) {
        throw new Error(
            'Public clauses workflow could not find the "Add Clause" button.'
        );
    }
    await addClause.click();
    await addClause.click();

    await captureWorkflowState(
        page,
        site,
        "clauses-default-opened"
    );

    await selectFilterCategory(page, "Source/Agency", 0);
    await selectAllSourceAgencyValues(page);
    await selectFilterCategory(page, "Alternate", 1);
    await selectBasicAlternateValue(page);
    await clickButton(page, "Apply Filter");

    await captureWorkflowState(
        page,
        site,
        "clauses-source-agency-alternate-basic"
    );

    await clickButton(page, "Keyword");
    await captureWorkflowState(
        page,
        site,
        "clauses-keyword"
    );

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
}

module.exports = {
    runClausesWorkflow
};
