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
    "[role='tablist'][aria-orientation='vertical']",
    "main"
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

const OPEN_MODAL_SELECTOR = [
    ".modal.show",
    ".modal[style*='display: block']",
    "[role='dialog']:not([aria-hidden='true'])",
    "[aria-modal='true']",
    ".swal2-popup",
    ".ant-modal",
    ".MuiDialog-root",
    ".offcanvas.show"
].join(", ");

const GLOBAL_IGNORED_LABELS = new Set([
    "print",
    "export",
    "download",
    "share",
    "copy link",
    "back",
    "on the same page"
]);

const ENDPOINT_SIDEBAR_RULES = {
    award: {
        allow: ["subsidiaries"],
        ignore: ["award overview", "overview", "key details"]
    },
    vehicle: {
        allow: ["prime awardees", "task orders"],
        ignore: ["key details", "spend by agencies", "classifications"]
    },
    agency: {
        allow: [
            "award spending",
            "vendors",
            "classifications",
            "solicitations",
            "hierarchy"
        ],
        ignore: []
    },
    contract: {
        allow: ["task orders"],
        ignore: ["contract overview"]
    },
    vendor: {
        allow: [
            "contracts",
            "awards",
            "classifications",
            "state",
            "as a subcontractor",
            "as a prime"
        ],
        ignore: ["vendor overview", "overview", "key details"]
    },
    "wage-determination": {
        allow: ["states & counties", "document", "history"],
        ignore: ["on the same page", "print"]
    }
};

function isAllowedPublicHost(hostname, site) {
    const host = String(hostname || "").toLowerCase();
    const configuredHost = site?.parsedStartUrl?.hostname?.toLowerCase();
    return (
        host === "www.nlproducts.net" ||
        host === "www.govcon360.ai" ||
        host === "govcon360.ai" ||
        (Boolean(configuredHost) && host === configuredHost)
    );
}

function getDetailIdentity(pageUrl, site = null) {
    let url;
    try {
        url = new URL(pageUrl);
    } catch {
        return null;
    }

    if (!isAllowedPublicHost(url.hostname, site)) {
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
    if (!ENDPOINT_SIDEBAR_RULES[endpoint]) {
        return null;
    }

    const pageFolder = endpoint === "award" &&
        segments[2].toUpperCase() === "NUDD"
        ? "award-NUDD"
        : `${endpoint}-detail`;

    return {
        endpoint,
        pageUrl: url.href,
        baseWorkflowSlug: `${endpoint}-detail-workflow`,
        pageFolder
    };
}

function resolveWorkflowFolderName(site, outputRoot, baseSlug) {
    const cleanSlug = String(baseSlug).replace(/^(?:\d+-)+/, "");
    if (
        Number.isInteger(site.currentWorkflowPageNumber) &&
        site.currentWorkflowPageNumber > 0
    ) {
        return `${String(site.currentWorkflowPageNumber).padStart(3, "0")}-${cleanSlug}`;
    }

    const pagesRoot = path.join(outputRoot, "public", "pages");
    const usedNumbers = new Set();
    if (fs.existsSync(pagesRoot)) {
        for (const entry of fs.readdirSync(pagesRoot, { withFileTypes: true })) {
            if (!entry.isDirectory()) continue;
            const match = entry.name.match(/^(\d+)-/);
            if (match) usedNumbers.add(Number(match[1]));
        }
    }
    let nextNum = 1;
    while (usedNumbers.has(nextNum)) nextNum++;
    return `${String(nextNum).padStart(3, "0")}-${cleanSlug}`;
}

function slugifyStateName(label, fallback) {
    return String(label || fallback)
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "") || fallback;
}

function normalizeLabel(label) {
    return String(label || "")
        .replace(/\s+/g, " ")
        .trim()
        .toLowerCase();
}

async function waitForDetailPanelSettled(page) {
    try {
        await page.waitForFunction(() => {
            const main = document.querySelector(
                "main, [role='main'], #content, #main-content"
            ) || document.body;
            const loading = Array.from(main.querySelectorAll(
                "[aria-busy='true'], [role='progressbar'], " +
                ".page-skeleton, .main-loader, " +
                "[class*='spinner' i], [class*='loading' i], " +
                "[class*='loader' i], [class*='skeleton' i]"
            )).some(element => {
                const style = window.getComputedStyle(element);
                return (
                    style.display !== "none" &&
                    style.visibility !== "hidden" &&
                    Number.parseFloat(style.opacity) !== 0 &&
                    element.getClientRects().length > 0
                );
            });
            return !loading;
        }, null, { timeout: 25000, polling: 250 });
    } catch {
        // Proceed with current rendered state if a background indicator persists.
    }
    await waitForPageReady(page, { waitForStableContent: true });
}

async function hasVisibleModal(page) {
    return page.locator(OPEN_MODAL_SELECTOR).first()
        .isVisible().catch(() => false);
}

async function captureState(
    page,
    site,
    identity,
    workflowFolderName,
    stateName,
    interaction = null
) {
    const cleanStateName = String(stateName).replace(/^(?:\d+-)+/, "");
    const modalOpen = Boolean(interaction) && await hasVisibleModal(page);
    const pageData = await extractPageData(page, {
        excludeSelectors: ["footer", "[role='contentinfo']"],
        topmostLayerOnly: modalOpen
    });
    pageData.captureLabel = cleanStateName;
    pageData.pageInfo.url = identity.pageUrl;

    const output = site.publicOutputConfig;
    if (!output?.outputRoot) {
        throw new Error("Public data detail workflow output configuration is missing.");
    }

    const stateFolder = path.join(
        output.outputRoot,
        "public",
        "pages",
        workflowFolderName,
        cleanStateName
    );
    fs.mkdirSync(stateFolder, { recursive: true });

    const jsonPath = path.join(stateFolder, `${cleanStateName}.json`);
    const screenshotPath = path.join(stateFolder, "screenshot.png");
    if (interaction) {
        pageData.interaction = {
            ...interaction,
            type: modalOpen ? "modal" : interaction.type,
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

async function collectSidebarControls(page, pageUrl, endpoint) {
    const rules = ENDPOINT_SIDEBAR_RULES[endpoint] || null;
    const allowList = rules?.allow || null;
    const ignoreSet = new Set([
        ...GLOBAL_IGNORED_LABELS,
        ...(rules?.ignore || [])
    ]);

    const sidebars = page.locator(DETAIL_SIDEBARS);
    const candidates = [];
    const seenLabels = new Set();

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
                        "header, nav[aria-label*='main' i], " +
                        ".modal.show, [role='dialog'], [aria-modal='true'], " +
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

            if (!details) {
                continue;
            }

            const label = details.text || details.ariaLabel || details.title;
            const normLabel = normalizeLabel(label);
            if (!normLabel || ignoreSet.has(normLabel)) {
                continue;
            }

            if (allowList && !allowList.includes(normLabel)) {
                continue;
            }

            if (!allowList && details.active) {
                continue;
            }

            if (seenLabels.has(normLabel)) {
                continue;
            }
            seenLabels.add(normLabel);
            candidates.push({
                sidebarIndex,
                controlIndex,
                label,
                normLabel
            });
        }
    }

    if (allowList) {
        candidates.sort(
            (a, b) => allowList.indexOf(a.normLabel) - allowList.indexOf(b.normLabel)
        );
    }

    return candidates;
}

async function runPublicDataDetailWorkflow({ page, site, pageUrl }) {
    const identity = getDetailIdentity(pageUrl, site);
    if (!identity) {
        return false;
    }

    console.log(`Running public data detail workflow: ${identity.pageUrl}`);

    const output = site.publicOutputConfig;
    if (!output?.outputRoot) {
        throw new Error("Public data detail workflow output configuration is missing.");
    }

    await page.evaluate(() => {
        window.print = () => {};
    });

    await waitForDetailPanelSettled(page);
    if (ENDPOINT_SIDEBAR_RULES[identity.endpoint]?.allow?.length) {
        const expectedLabels = ENDPOINT_SIDEBAR_RULES[identity.endpoint].allow;
        await page.waitForFunction(
            labels => {
                const bodyText = (document.body.innerText || "").toLowerCase();
                return labels.some(label => bodyText.includes(label));
            },
            expectedLabels,
            { timeout: 15000, polling: 250 }
        ).catch(() => {});
    }

    const workflowFolderName = resolveWorkflowFolderName(
        site,
        output.outputRoot,
        identity.baseWorkflowSlug
    );
    site.lastWorkflowFolderName = workflowFolderName;

    await captureState(
        page,
        site,
        identity,
        workflowFolderName,
        identity.pageFolder
    );

    const controlsToClick = await collectSidebarControls(
        page,
        identity.pageUrl,
        identity.endpoint
    );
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

        console.log(
            `Clicking ${identity.endpoint} sidebar item: "${controlInfo.label}"`
        );
        await control.click({ timeout: 10000 });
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
            await waitForDetailPanelSettled(page);
            continue;
        }

        if (currentUrl.hash !== originalUrl.hash) {
            await page.evaluate(url => {
                window.history.replaceState(window.history.state, "", url);
            }, identity.pageUrl);
        }

        await waitForDetailPanelSettled(page);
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
        await captureState(
            page,
            site,
            identity,
            workflowFolderName,
            stateName,
            {
                type: "sidebar",
                label: controlInfo.label
            }
        );
    }

    await page.goto(identity.pageUrl, {
        waitUntil: "domcontentloaded",
        timeout: 90000
    });
    await waitForDetailPanelSettled(page);

    site.publicDetailCaptureUrls ||= new Set();
    site.publicDetailCaptureUrls.add(identity.pageUrl);
    return true;
}

module.exports = {
    getDetailIdentity,
    runPublicDataDetailWorkflow
};