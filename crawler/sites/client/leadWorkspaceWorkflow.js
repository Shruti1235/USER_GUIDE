const fs = require("fs");
const path = require("path");
const { extractPageData } = require("../../common/dataExtractor");
const { saveScreenshot } = require("../../common/screenshot");
const { recordPageCapture } = require("../../common/outputManager");
const { getClientWorkflowStateDirectory } = require("./workflowOutput");

const CLIENT_HOST = "asponte-stg.nlproducts.net";
const LEAD_WORKSPACE_PATH = /^\/lead-workspace\/?$/i;

function isClientLeadWorkspacePage(pageUrl) {
    try {
        const url = new URL(pageUrl);
        return url.hostname.toLowerCase() === CLIENT_HOST &&
            LEAD_WORKSPACE_PATH.test(url.pathname);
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

async function captureLeadWorkspaceState(page, site, pageUrl, state) {
    const outputRoot = site.clientOutputConfig?.outputRoot;
    if (!outputRoot) throw new Error("Client Lead Workspace output path is missing.");

    const folderPath = getClientWorkflowStateDirectory(
        site, "lead-workspace-workflow", state.folder
    );
    const jsonPath = path.join(folderPath, `${state.file}.json`);
    const screenshotPath = path.join(folderPath, "screenshot.png");
    const pageData = await extractPageData(page, {
        excludeSelectors: ["footer", "[role='contentinfo']"]
    });
    pageData.pageInfo.url = pageUrl;
    pageData.captureLabel = `client-lead-workspace-${state.file}`;
    if (state.interaction) {
        pageData.interaction = { ...state.interaction, parentUrl: pageUrl };
    }

    fs.mkdirSync(folderPath, { recursive: true });
    await saveScreenshot(page, screenshotPath, { allowFontFallback: true });
    fs.writeFileSync(jsonPath, JSON.stringify(pageData, null, 2), "utf8");
    recordPageCapture(
        site.navigationTracker,
        pageData,
        { jsonPath, screenshotPath },
        state.interaction
            ? { interaction: pageData.interaction }
            : { captureType: "page", requestedUrl: pageUrl }
    );
    console.log(`Client Lead Workspace ${state.file} capture saved: ${jsonPath}`);
}

async function waitForLeadWorkspace(page) {
    await page.getByRole("heading", { name: "Lead Workspace", exact: true }).waitFor({
        state: "visible",
        timeout: 30000
    });
    const ready = await page.waitForFunction(() => {
        const text = (document.body?.innerText || "").replace(/\s+/g, " ");
        return ["In Evaluation", "Save for Later", "Contender Now", "Plans to Pursue"]
            .every(heading => text.includes(heading));
    }, undefined, { timeout: 45000, polling: 250 }).then(() => true).catch(() => false);
    if (!ready) throw new Error("Lead Workspace columns did not finish rendering.");
    await page.waitForTimeout(700);
}

async function openMore(page) {
    const moreButton = await firstVisible(
        page.getByRole("button", { name: /^More$/i })
    );
    if (!moreButton) throw new Error('Could not find the "More" filters button.');
    await moreButton.click({ timeout: 10000 });
    await page.getByText("NAICS Code", { exact: true }).first().waitFor({
        state: "visible",
        timeout: 10000
    });
    await page.getByRole("button", { name: "Apply Filters", exact: true }).waitFor({
        state: "visible",
        timeout: 10000
    });
}

async function findNaicsDropdown(page) {
    // The native #NaicsCode select is Select2's hidden backing control. Its
    // visible control is the combobox labelled/controlled by this confirmed
    // Select2 container ID from the live Lead Workspace DOM.
    const select2Control = await firstVisible(page.locator(
        '.select2-selection[aria-labelledby="select2-NaicsCode-container"], ' +
        '.select2-selection[aria-controls="select2-NaicsCode-container"]'
    ));
    if (select2Control) return select2Control;

    const labelledControl = await firstVisible(page.getByLabel("NAICS Code", { exact: true }));
    if (labelledControl &&
        !((await labelledControl.getAttribute("class") || "").includes("select2-hidden-accessible"))) {
        return labelledControl;
    }

    const label = await firstVisible(page.getByText("NAICS Code", { exact: true }));
    if (!label) return null;
    for (const block of [label.locator("xpath=.."), label.locator("xpath=following-sibling::*[1]")]) {
        const controls = block.locator(
            "select, input, button, [role='combobox'], .select2-selection"
        );
        const control = await firstVisible(controls);
        if (control) return control;
    }

    const labelBox = await label.boundingBox();
    if (!labelBox) return null;
    const candidates = page.locator(
        "select, input, button, [role='combobox'], .select2-selection"
    );
    let nearest = null;
    let nearestDistance = Infinity;
    for (let index = 0; index < await candidates.count(); index++) {
        const candidate = candidates.nth(index);
        if (!await candidate.isVisible().catch(() => false)) continue;
        const box = await candidate.boundingBox();
        if (!box || box.width < 120 || box.x < labelBox.x - 15 ||
            box.y < labelBox.y + labelBox.height - 2 ||
            box.y > labelBox.y + labelBox.height + 80) continue;
        const distance = box.y - (labelBox.y + labelBox.height);
        if (distance < nearestDistance) {
            nearest = candidate;
            nearestDistance = distance;
        }
    }
    return nearest;
}

async function chooseFirstNaicsOption(page) {
    const dropdown = await findNaicsDropdown(page);
    if (!dropdown) throw new Error("Could not find the NAICS Code dropdown.");
    await dropdown.click({ timeout: 10000 });

    const optionSelectors = [
        '[role="option"]',
        ".select2-results__option",
        ".dropdown-menu.show .dropdown-item"
    ];
    let options = null;
    for (const selector of optionSelectors) {
        const visible = await firstVisible(page.locator(selector));
        if (visible) {
            options = page.locator(selector);
            break;
        }
    }
    if (!options) throw new Error("The NAICS Code dropdown did not show any options.");

    await page.waitForFunction(() => {
        const candidates = Array.from(document.querySelectorAll(
            '[role="option"], .select2-results__option, .dropdown-menu.show .dropdown-item'
        ));
        return candidates.some(option => {
            const text = (option.innerText || "").replace(/\s+/g, " ").trim();
            const style = window.getComputedStyle(option);
            return text && !/^(all naics codes|loading|searching|no results)/i.test(text) &&
                option.getAttribute("aria-disabled") !== "true" &&
                style.display !== "none" && style.visibility !== "hidden" &&
                option.getClientRects().length > 0;
        });
    }, undefined, { timeout: 15000, polling: 200 });

    let firstOption = null;
    for (let index = 0; index < await options.count(); index++) {
        const candidate = options.nth(index);
        const label = (await candidate.innerText()).replace(/\s+/g, " ").trim();
        if (!label || /^(all naics codes|loading|searching|no results)/i.test(label) ||
            !await candidate.isVisible().catch(() => false) ||
            await candidate.getAttribute("aria-disabled") === "true") continue;
        firstOption = candidate;
        break;
    }
    if (!firstOption) throw new Error("No selectable NAICS Code option was found.");

    const selectedLabel = (await firstOption.innerText()).replace(/\s+/g, " ").trim();
    await firstOption.click({ timeout: 10000 });
    await page.keyboard.press("Escape").catch(() => {});
    return selectedLabel;
}

async function waitForLeadWorkspaceResults(page, previousText) {
    const settled = await page.waitForFunction(previous => {
        const text = (document.body?.innerText || "").replace(/\s+/g, " ");
        const hasColumns = ["In Evaluation", "Save for Later", "Contender Now", "Plans to Pursue"]
            .every(heading => text.includes(heading));
        if (!hasColumns || text === previous) {
            window.__clientLeadWorkspaceStable = null;
            return false;
        }
        const fingerprint = text;
        const prior = window.__clientLeadWorkspaceStable;
        if (!prior || prior.fingerprint !== fingerprint) {
            window.__clientLeadWorkspaceStable = { fingerprint, since: Date.now() };
            return false;
        }
        return Date.now() - prior.since >= 1000;
    }, previousText, { timeout: 20000, polling: 250 }).then(() => true).catch(() => false);
    if (!settled) {
        console.warn("Client Lead Workspace results did not show a stable text change before timeout; capturing the rendered state after Apply Filters.");
        await page.waitForTimeout(1500);
        return;
    }
    await page.waitForTimeout(500);
}

async function openFirstLeadStatusDropdown(page) {
    const editButton = await firstVisible(page.locator('button[aria-label="Edit lead"]'));
    if (!editButton) throw new Error("Could not find an Edit lead button on the filtered lead card.");
    await editButton.click({ timeout: 10000 });

    const modal = await firstVisible(page.locator(".lead-workspace-modal-backdrop"));
    if (!modal) throw new Error("The Edit Lead modal did not open.");
    const statusLabel = modal.getByText("Lead Workspace Status", { exact: true });
    const visibleStatusLabel = await firstVisible(statusLabel);
    if (!visibleStatusLabel) throw new Error("The Edit Lead dialog did not show Lead Workspace Status.");

    let dropdown = await firstVisible(
        modal.getByLabel("Lead Workspace Status", { exact: true })
    );
    if (dropdown) {
        const className = await dropdown.getAttribute("class") || "";
        const id = await dropdown.getAttribute("id");
        if (className.includes("select2-hidden-accessible") && id) {
            dropdown = await firstVisible(modal.locator(
                `.select2-selection[aria-labelledby="select2-${id}-container"], ` +
                `.select2-selection[aria-controls="select2-${id}-container"]`
            ));
        }
    }

    if (!dropdown) {
        const label = await firstVisible(statusLabel);
        for (const block of [label.locator("xpath=.."), label.locator("xpath=following-sibling::*[1]")]) {
            const controls = block.locator(
                '.select2-selection[role="combobox"], [role="combobox"]:not(select), select:not(.select2-hidden-accessible), input, button'
            );
            dropdown = await firstVisible(controls);
            if (dropdown) break;
        }
    }
    if (!dropdown) throw new Error("Could not find the Lead Workspace Status dropdown.");

    await dropdown.click({ timeout: 10000, force: true });
    await page.waitForTimeout(400);
}

async function runClientLeadWorkspaceWorkflow({ page, site, pageUrl }) {
    if (!isClientLeadWorkspacePage(pageUrl) || site.clientLeadWorkspaceWorkflowAttempted) {
        return false;
    }
    site.clientLeadWorkspaceWorkflowAttempted = true;

    const states = [
        { folder: "001-lead-workspace", file: "lead-workspace" },
        {
            folder: "002-more",
            file: "more",
            interaction: { type: "expand-filters", label: "Open More filters" }
        },
        {
            folder: "003-apply-filter",
            file: "apply-filter",
            interaction: { type: "apply-filter", label: "Apply first NAICS Code option" }
        },
        {
            folder: "004-status",
            file: "status",
            interaction: { type: "lead-status-dropdown", label: "Open Lead Workspace Status dropdown" }
        }
    ];

    try {
        await waitForLeadWorkspace(page);
        await captureLeadWorkspaceState(page, site, pageUrl, states[0]);
        site.clientLeadWorkspaceWorkflowCaptured = true;
    } catch (error) {
        site.clientLeadWorkspaceWorkflowCaptureFailed = true;
        console.error(`Client Lead Workspace default capture failed: ${error.message}`);
        return false;
    }

    try {
        console.log("Client Lead Workspace: opening More filters.");
        await openMore(page);
        await captureLeadWorkspaceState(page, site, pageUrl, states[1]);
    } catch (error) {
        console.warn(`Client Lead Workspace More step failed; continuing: ${error.message}`);
        return true;
    }

    let filterCaptured = false;
    try {
        console.log("Client Lead Workspace: selecting the first NAICS Code option.");
        const selectedNaics = await chooseFirstNaicsOption(page);
        const previousText = await page.locator("body").innerText();
        states[2].interaction.label = `Apply Filters; NAICS Code ${selectedNaics}`;
        await page.getByRole("button", { name: "Apply Filters", exact: true }).click({
            timeout: 10000
        });
        await waitForLeadWorkspaceResults(page, previousText);
        await captureLeadWorkspaceState(page, site, pageUrl, states[2]);
        filterCaptured = true;
    } catch (error) {
        console.warn(`Client Lead Workspace Apply Filters step failed: ${error.message}`);
    }

    if (filterCaptured) {
        try {
            console.log("Client Lead Workspace: opening the first lead's status dropdown.");
            await openFirstLeadStatusDropdown(page);
            await captureLeadWorkspaceState(page, site, pageUrl, states[3]);
        } catch (error) {
            console.warn(`Client Lead Workspace Status step failed: ${error.message}`);
        }
    }

    try {
        await page.goto(pageUrl, { waitUntil: "domcontentloaded", timeout: 60000 });
        await page.getByRole("heading", { name: "Lead Workspace", exact: true }).waitFor({
            state: "visible",
            timeout: 20000
        });
    } catch (error) {
        console.warn(`Client Lead Workspace page could not be restored after workflow: ${error.message}`);
    }

    return true;
}

module.exports = {
    isClientLeadWorkspacePage,
    runClientLeadWorkspaceWorkflow
};
