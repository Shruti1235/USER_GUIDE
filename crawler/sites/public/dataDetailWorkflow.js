const fs = require("fs");
const path = require("path");
const { extractPageData } = require("../../common/dataExtractor");
const { saveScreenshot, waitForPageReady } = require("../../common/screenshot");
const { recordPageCapture } = require("../../common/outputManager");

const DETAIL_SIDEBARS = [
    "aside",
    "[role='complementary']",
    "[class*='sidebar' i]",
    "[id*='sidebar' i]",
    "[aria-label*='sidebar' i]",
    "[class*='side-nav' i]",
    "[class*='sidenav' i]",
    "nav[aria-orientation='vertical']",
    "[role='tablist'][aria-orientation='vertical']"
].join(", ");

const SIDEBAR_CONTROLS = [
    "button",
    "[role='button']",
    "[role='tab']",
    "[role='menuitem']",
    "a[href]",
    "[onclick]",
    "[data-toggle='tab']",
    "[data-bs-toggle='tab']",
    "input[type='button']",
    "summary",
    "[tabindex]:not([tabindex='-1'])"
].join(", ");

function getDetailIdentity(pageUrl) {
    let url;
    try {
        url = new URL(pageUrl);
    } catch {
        return null;
    }

    if (url.hostname.toLowerCase() !== "www.nlproducts.net") {
        return null;
    }

    const segments = url.pathname.split("/").filter(Boolean);
    if (
        segments[0]?.toLowerCase() !== "data" ||
        !(
            segments.length === 3 ||
            (segments.length === 4 &&
                segments[1].toLowerCase() === "wage-determination")
        )
    ) {
        return null;
    }

    const endpoint = segments[1].toLowerCase();
    const pageFolder = endpoint === "award" &&
        segments[2].toUpperCase() === "NUDD"
        ? "award-NUDD"
        : `${endpoint}-detail`;

    return {
        endpoint,
        pageUrl: url.href,
        workflowFolder: `${endpoint}-detail-workflow`,
        pageFolder
    };
}

function allocateFolderNumber(site, outputRoot) {
    if (!Number.isInteger(site.publicDetailWorkflowSequence)) {
        const pagesRoot = path.join(outputRoot, "public", "pages");
        let highestExistingNumber = 0;
        if (fs.existsSync(pagesRoot)) {
            for (const entry of fs.readdirSync(pagesRoot, {
                withFileTypes: true
            })) {
                if (!entry.isDirectory()) {
                    continue;
                }
                const match = entry.name.match(/^(\d+)-/);
                if (!match || /-detail-workflow$/i.test(entry.name)) {
                    continue;
                }
                highestExistingNumber = Math.max(
                    highestExistingNumber,
                    Number(match[1])
                );
            }
        }
        site.publicDetailWorkflowSequence = highestExistingNumber;
    }

    site.publicDetailWorkflowSequence++;
    return String(site.publicDetailWorkflowSequence).padStart(3, "0");
}

function slugifyStateName(label, fallback) {
    return String(label || fallback)
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "") || fallback;
}

async function firstVisible(locator) {
    for (let index = 0; index < await locator.count(); index++) {
        const candidate = locator.nth(index);
        if (await candidate.isVisible()) {
            return candidate;
        }
    }
    return null;
}

async function captureState(
    page,
    site,
    identity,
    stateName,
    interaction = null
) {
    const pageData = await extractPageData(page, {
        excludeSelectors: ["footer", "[role='contentinfo']"]
    });
    const numberedStateName = `${allocateFolderNumber(
        site,
        site.publicOutputConfig.outputRoot
    )}-${stateName}`;
    pageData.captureLabel = numberedStateName;
    pageData.pageInfo.url = identity.pageUrl;

    const output = site.publicOutputConfig;
    if (!output?.outputRoot) {
        throw new Error("Public data detail workflow output configuration is missing.");
    }

    const stateFolder = path.join(
        output.outputRoot,
        "public",
        "pages",
        identity.workflowFolder,
        numberedStateName
    );
    fs.mkdirSync(stateFolder, { recursive: true });

    const jsonPath = path.join(stateFolder, `${numberedStateName}.json`);
    const screenshotPath = path.join(stateFolder, "screenshot.png");
    if (interaction) {
        pageData.interaction = {
            ...interaction,
            parentUrl: identity.pageUrl
        };
    }
    recordPageCapture(
        site.navigationTracker,
        pageData,
        {
            jsonPath,
            screenshotPath: output.saveScreenshots ? screenshotPath : null
        },
        interaction
            ? { interaction: pageData.interaction }
            : undefined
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

async function collectSidebarControls(page, pageUrl) {
    const sidebars = page.locator(DETAIL_SIDEBARS);
    const controlsToClick = [];
    const seenControls = new Set();

    for (let sidebarIndex = 0; sidebarIndex < await sidebars.count(); sidebarIndex++) {
        const controls = sidebars.nth(sidebarIndex).locator(SIDEBAR_CONTROLS);
        for (let controlIndex = 0; controlIndex < await controls.count(); controlIndex++) {
            const control = controls.nth(controlIndex);
            if (!await control.isVisible()) {
                continue;
            }

            const details = await control.evaluate((element, currentUrl) => {
                const text = (element.innerText || "").replace(/\s+/g, " ").trim();
                const ariaLabel = element.getAttribute("aria-label") || "";
                const title = element.getAttribute("title") || "";
                const href = element.getAttribute("href");
                const disabled = element.matches(":disabled") ||
                    element.closest("[aria-disabled='true']") !== null;
                if (
                    disabled ||
                    element.matches(
                        "input[type='checkbox'], input[type='radio'], " +
                        "[role='checkbox'], [role='switch'], [aria-checked]"
                    ) ||
                    element.closest(
                        "[class*='filter' i], [id*='filter' i], " +
                        "[class*='faq' i], [id*='faq' i], .accordion"
                    )
                ) {
                    return null;
                }

                if (href && !href.startsWith("#") && href !== "#" &&
                    !/^javascript:/i.test(href)) {
                    try {
                        const target = new URL(href, window.location.href);
                        const current = new URL(currentUrl);
                        if (
                            target.origin !== current.origin ||
                            target.pathname !== current.pathname ||
                            target.search !== current.search
                        ) {
                            return null;
                        }
                    } catch {
                        return null;
                    }
                }

                const className = typeof element.className === "string"
                    ? element.className
                    : "";
                const parentClassName =
                    typeof element.parentElement?.className === "string"
                        ? element.parentElement.className
                        : "";
                const active = element.getAttribute("aria-selected") === "true" ||
                    element.getAttribute("aria-current") === "page" ||
                    element.getAttribute("aria-pressed") === "true" ||
                    /\b(active|selected|current)\b/i.test(className) ||
                    /\b(active|selected|current)\b/i.test(parentClassName);

                return { text, ariaLabel, title, href, className, active };
            }, pageUrl);

            if (!details || details.active) {
                continue;
            }

            const label = details.text || details.ariaLabel || details.title ||
                `sidebar-state-${controlsToClick.length + 1}`;
            const key = [
                details.href || "",
                details.ariaLabel,
                details.title,
                details.text,
                details.className
            ].join("|");
            if (seenControls.has(key)) {
                continue;
            }
            seenControls.add(key);
            controlsToClick.push({ sidebarIndex, controlIndex, label });
        }
    }

    return controlsToClick;
}

async function runPublicDataDetailWorkflow({ page, site, pageUrl }) {
    const identity = getDetailIdentity(pageUrl);
    if (!identity) {
        return false;
    }

    console.log(`Running public data detail workflow: ${identity.pageUrl}`);

    const output = site.publicOutputConfig;
    if (!output?.outputRoot) {
        throw new Error("Public data detail workflow output configuration is missing.");
    }
    identity.workflowFolder = `${allocateFolderNumber(site, output.outputRoot)}-${identity.workflowFolder}`;

    await captureState(page, site, identity, identity.pageFolder);

    const controlsToClick = await collectSidebarControls(page, identity.pageUrl);
    const initialVisibleText = (await page.locator("body").innerText())
        .replace(/\s+/g, " ")
        .trim();
    const seenContent = new Set([initialVisibleText]);

    for (const controlInfo of controlsToClick) {
        const control = page.locator(DETAIL_SIDEBARS)
            .nth(controlInfo.sidebarIndex)
            .locator(SIDEBAR_CONTROLS)
            .nth(controlInfo.controlIndex);
        if (!await control.isVisible() || !await control.isEnabled()) {
            continue;
        }

        await control.click();
        const currentUrl = new URL(page.url());
        const originalUrl = new URL(identity.pageUrl);
        if (
            currentUrl.origin !== originalUrl.origin ||
            currentUrl.pathname !== originalUrl.pathname ||
            currentUrl.search !== originalUrl.search
        ) {
            await page.goto(identity.pageUrl, {
                waitUntil: "domcontentloaded",
                timeout: 90000
            });
            await waitForPageReady(page, { waitForStableContent: true });
            continue;
        }

        if (currentUrl.hash !== originalUrl.hash) {
            await page.evaluate(url => {
                window.history.replaceState(window.history.state, "", url);
            }, identity.pageUrl);
        }

        await waitForPageReady(page, { waitForStableContent: true });
        const visibleText = (await page.locator("body").innerText())
            .replace(/\s+/g, " ")
            .trim();
        if (!visibleText || seenContent.has(visibleText)) {
            continue;
        }
        seenContent.add(visibleText);

        const stateName = slugifyStateName(
            controlInfo.label,
            `sidebar-state-${seenContent.size}`
        );
        await captureState(page, site, identity, stateName, {
            type: "sidebar",
            label: controlInfo.label
        });
    }

    await page.goto(identity.pageUrl, {
        waitUntil: "domcontentloaded",
        timeout: 90000
    });
    await waitForPageReady(page, { waitForStableContent: true });

    site.publicDetailCaptureUrls ||= new Set();
    site.publicDetailCaptureUrls.add(identity.pageUrl);
    return true;
}

module.exports = {
    getDetailIdentity,
    runPublicDataDetailWorkflow
};
