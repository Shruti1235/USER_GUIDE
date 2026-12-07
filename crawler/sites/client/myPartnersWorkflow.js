const fs = require("fs");
const path = require("path");
const { extractPageData } = require("../../common/dataExtractor");
const { recordPageCapture } = require("../../common/outputManager");
const { getClientWorkflowStateDirectory } = require("./workflowOutput");

const CLIENT_HOST = "asponte-stg.nlproducts.net";
const MY_PARTNERS_PATH = /^\/my-partners\/?$/i;
const PARTNER_TABS = [
    { folder: "invitations", file: "invitations", labels: ["Invitations"] },
    { folder: "opportunities", file: "opportunities", labels: ["Opportunities", "Opportunties"] },
    { folder: "documents", file: "documents", labels: ["Documents"] },
    { folder: "messages", file: "messages", labels: ["Messages"] },
    { folder: "saved-comparisons", file: "saved-comparisons", labels: ["Saved Comparisons"] }
];

function isClientMyPartnersPage(pageUrl) {
    try {
        const url = new URL(pageUrl);
        return url.hostname.toLowerCase() === CLIENT_HOST &&
            MY_PARTNERS_PATH.test(url.pathname);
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

async function capturePartnerTab(page, site, pageUrl, tab) {
    const outputRoot = site.clientOutputConfig?.outputRoot;
    if (!outputRoot) throw new Error("Client My Partners output path is missing.");

    const folderPath = getClientWorkflowStateDirectory(
        site, "my-partners-workflow", tab.folder
    );
    const jsonPath = path.join(folderPath, tab.file + ".json");
    const screenshotPath = path.join(folderPath, "screenshot.png");
    const pageData = await extractPageData(page, {
        excludeSelectors: ["footer", "[role='contentinfo']"]
    });
    pageData.pageInfo.url = page.url() || pageUrl;
    pageData.captureLabel = "client-my-partners-" + tab.file;
    pageData.interaction = {
        type: "my-partners-tab",
        label: "Capture " + tab.labels[0] + " tab",
        parentUrl: pageUrl
    };

    fs.mkdirSync(folderPath, { recursive: true });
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
        { interaction: pageData.interaction }
    );
    console.log("Client My Partners " + tab.file + " capture saved: " + jsonPath);
}

async function waitForMyPartnersReady(page) {
    await page.getByRole("heading", { name: "My Partners", exact: true }).waitFor({
        state: "visible",
        timeout: 30000
    });
    await page.locator("#main-content").waitFor({
        state: "visible",
        timeout: 15000
    });
    await page.waitForFunction(() => {
        const main = document.querySelector("#main-content");
        return Boolean(main &&
            Array.from(main.querySelectorAll("*")).some(element => {
                const text = (element.textContent || "").trim();
                return ["Invitations", "Opportunities", "Opportunties"].includes(text);
            }));
    }, undefined, { timeout: 30000, polling: 250 });
    await page.waitForTimeout(500);
}

async function waitForTabContent(page, label) {
    const observedLabel = label === "Opportunities" ? ["Opportunities", "Opportunties"] : [label];
    await page.waitForFunction(labels => {
        const main = document.querySelector("#main-content");
        if (!main) return false;
        const text = main.innerText.replace(/\s+/g, " ").trim();
        if (!labels.some(label => text.includes(label))) return false;
        const state = window.__clientMyPartnersTabStable;
        if (!state || state.text !== text) {
            window.__clientMyPartnersTabStable = { text, since: Date.now() };
            return false;
        }
        return Date.now() - state.since >= 800;
    }, observedLabel, { timeout: 30000, polling: 250 });
    await page.waitForTimeout(250);
}

async function clickPartnerTab(page, tab) {
    let tabControl = null;
    for (const label of tab.labels) {
        tabControl = await firstVisible(
            page.locator("#main-content").getByText(label, { exact: true })
        );
        if (tabControl) break;
    }
    if (!tabControl) {
        throw new Error("Could not find the My Partners tab: " + tab.labels[0]);
    }
    await tabControl.click({ timeout: 10000 });
    await waitForTabContent(page, tab.labels[0]);
}

async function findActivePartnerTab(page) {
    const activeLabel = await page.locator("#main-content").evaluate(main => {
        const labels = [
            "Invitations",
            "Opportunities",
            "Opportunties",
            "Documents",
            "Messages",
            "Saved Comparisons"
        ];
        for (const label of labels) {
            const matches = Array.from(main.querySelectorAll("*")).filter(element =>
                element.children.length === 0 &&
                (element.textContent || "").trim() === label
            );
            for (const element of matches) {
                let ancestor = element;
                while (ancestor && ancestor !== main) {
                    if (ancestor.getAttribute("aria-selected") === "true" ||
                        ancestor.getAttribute("aria-current") === "page" ||
                        ancestor.classList.contains("active")) {
                        return label;
                    }
                    ancestor = ancestor.parentElement;
                }
            }
        }
        return null;
    });
    if (!activeLabel) return null;
    return PARTNER_TABS.find(tab => tab.labels.includes(activeLabel)) ||
        PARTNER_TABS.find(tab => activeLabel === "Opportunties" &&
            tab.labels.includes("Opportunities")) || null;
}

async function runClientMyPartnersWorkflow({ page, site, pageUrl }) {
    if (!isClientMyPartnersPage(pageUrl) || site.clientMyPartnersWorkflowAttempted) {
        return false;
    }
    site.clientMyPartnersWorkflowAttempted = true;
    try {
        await waitForMyPartnersReady(page);
    } catch (error) {
        site.clientMyPartnersWorkflowCaptureFailed = true;
        console.error("Client My Partners page did not become ready: " + error.message);
        return false;
    }

    let capturedCount = 0;
    let initialTab = null;
    try {
        initialTab = await findActivePartnerTab(page);
    } catch {
        // If the tab markup has no active-state marker, visit every tab below.
    }
    const tabsToCapture = initialTab
        ? [initialTab, ...PARTNER_TABS.filter(tab => tab !== initialTab)]
        : PARTNER_TABS;
    for (const tab of tabsToCapture) {
        try {
            if (tab !== initialTab) {
                console.log("Client My Partners: opening " + tab.labels[0] + " tab.");
                await clickPartnerTab(page, tab);
            } else {
                await waitForTabContent(page, tab.labels[0]);
            }
            await capturePartnerTab(page, site, pageUrl, tab);
            capturedCount++;
        } catch (error) {
            console.warn(
                "Client My Partners " + tab.labels[0] + " tab failed: " + error.message
            );
        }
    }

    if (capturedCount === PARTNER_TABS.length) {
        site.clientMyPartnersWorkflowCaptured = true;
    } else {
        site.clientMyPartnersWorkflowCaptureFailed = true;
        console.warn(
            "Client My Partners captured " + capturedCount + " of " +
            PARTNER_TABS.length + " tabs."
        );
    }

    try {
        await page.goto(pageUrl, { waitUntil: "domcontentloaded", timeout: 60000 });
        await waitForMyPartnersReady(page);
    } catch (error) {
        console.warn("Client My Partners page could not be restored after workflow: " + error.message);
    }
    return capturedCount > 0;
}

module.exports = {
    isClientMyPartnersPage,
    runClientMyPartnersWorkflow
};
