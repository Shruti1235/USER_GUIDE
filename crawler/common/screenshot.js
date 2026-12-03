const fs = require("fs");
const path = require("path");
const { acceptCookieConsent } = require("./cookieConsent");

function isTimeoutError(error) {
    return Boolean(error && (
        error.name === "TimeoutError" ||
        /timed out|timeout/i.test(error.message || "")
    ));
}

async function waitForLoadSoft(page, timeout = 2000) {
    try {
        await page.waitForLoadState("load", { timeout });
    } catch (error) {
        if (!isTimeoutError(error)) {
            throw error;
        }
        console.warn(
            `Load event did not fire within ${timeout}ms for ${page.url()}. ` +
            "Continuing with the rendered page."
        );
    }
}

const DEFAULT_REDACTION_SELECTORS = [
    "input[type='password']",
    "input[type='email']",
    "input[autocomplete='username'], input[autocomplete='email'], " +
        "input[autocomplete='current-password'], input[autocomplete='new-password']",
    "input[name*='email' i], input[id*='email' i], " +
        "input[placeholder*='email' i], input[aria-label*='email' i]",
    "input[name*='token' i], input[id*='token' i], " +
        "input[name*='secret' i], input[id*='secret' i], " +
        "input[name*='api-key' i], input[id*='api-key' i]",
    "input[name*='account' i], input[id*='account' i], " +
        "input[name*='client' i], input[id*='client' i], " +
        "input[placeholder*='client' i], input[aria-label*='client' i]",
    "[data-sensitive], [data-confidential], [data-private], " +
        "[data-client-name], [data-customer-name], [data-account-number]",
    "[class*='client-name' i], [class*='customer-name' i], " +
        "[class*='account-number' i], [class*='access-token' i], " +
        "[class*='api-key' i]"
];

async function getScreenshotRedaction(page) {
    const setting = process.env.CRAWLER_SCREENSHOT_REDACTION;
    let enabled = true;

    if (setting !== undefined) {
        const normalized = setting.trim().toLowerCase();
        if (normalized === "true" || normalized === "1") {
            enabled = true;
        } else if (normalized === "false" || normalized === "0") {
            enabled = false;
        } else {
            throw new Error(
                "CRAWLER_SCREENSHOT_REDACTION must be true, false, 1, or 0."
            );
        }
    }

    if (!enabled) {
        return {};
    }

    const configuredSelectors = (
        process.env.CRAWLER_SCREENSHOT_REDACTION_SELECTORS || ""
    ).split(",").map(selector => selector.trim()).filter(Boolean);

    const masks = [];
    for (const selector of [
        ...DEFAULT_REDACTION_SELECTORS,
        ...configuredSelectors
    ]) {
        const locator = page.locator(selector);
        const count = await locator.count();
        for (let index = 0; index < count; index++) {
            const field = locator.nth(index);
            const shouldMask = await field.evaluate(element =>
                element.tagName.toLowerCase() !== "input" || Boolean(element.value)
            );
            if (shouldMask) {
                masks.push(field);
            }
        }
    }

    masks.push(page.getByText(
        /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i
    ));
    masks.push(page.getByText(
        /(?:api[_ -]?key|access[_ -]?token|bearer)\s*[:=]\s*[A-Z0-9._~+/-]{8,}/i
    ));

    return {
        mask: masks,
        maskColor: "#000000"
    };
}

async function waitForPageReady(page, options = {}) {
    // Do not let slow third-party resources block page extraction. The crawler
    // navigates to DOMContentLoaded and then waits on page-specific readiness.
    await waitForLoadSoft(page);
    await acceptCookieConsent(page);

    const currentUrl = page.url();
    const pathname = new URL(currentUrl).pathname;

    const isDataListingPage = /^\/data\/[^/]+\/?$/.test(pathname);
    const isDataDetailPage =
        /^\/data\/[^/]+\/[^/]+(?:\/[^/]+)?\/?$/.test(pathname);

    if (isDataListingPage) {
        console.log(`Data page detected: ${currentUrl}`);
        console.log("Waiting for table data to load...");

        let tableReady = true;
        try {
            await page.waitForFunction(() => {
                const table = document.querySelector(
                    "#listView table#DataTables_Table_0"
                );
                const tableContainer = table?.closest(".nlTableContainer");

                const loader = tableContainer?.querySelector(".main-loader");
                const info = tableContainer?.querySelector(".table-info-display");

                if (!table || !tableContainer || !info) {
                    return false;
                }

                // Check whether loader is hidden.
                const loaderHidden = !loader ||
                    loader.classList.contains("d-none") ||
                    window.getComputedStyle(loader).display === "none";

                // Check whether actual rows have been populated.
                const rows = table.querySelectorAll("tbody tr");

                const hasActualData = Array.from(rows).some(row =>
                    Array.from(row.cells).some(cell =>
                        cell.innerText.trim().length > 0
                    )
                );

                // Check whether table entry information is populated.
                const infoText = info.innerText.trim();

                const hasEntryInfo =
                    /Showing\s+\d+\s+to\s+\d+\s+of\s+[\d,]+\s+entries/i
                        .test(infoText);

                return (
                    loaderHidden &&
                    rows.length > 0 &&
                    hasActualData &&
                    hasEntryInfo
                );

            }, undefined, {
                timeout: 45000
            });
        } catch (error) {
            if (!isTimeoutError(error)) {
                throw error;
            }
            tableReady = false;
            console.warn(
                "Table data did not finish loading before the timeout. " +
                "Capturing the rendered page as-is."
            );
        }
        if (tableReady) {
            console.log("Table data loaded successfully.");
        }
    } else if (isDataDetailPage) {
        console.log(`Data detail page detected: ${currentUrl}`);
        console.log("Waiting for detail data to load...");

        try {
            await page.waitForFunction(() => {
                const skeleton = document.querySelector(".page-skeleton");

                if (!skeleton) {
                    return true;
                }

                const style = window.getComputedStyle(skeleton);

                return (
                    style.display === "none" ||
                    style.visibility === "hidden" ||
                    Number.parseFloat(style.opacity) === 0 ||
                    skeleton.getClientRects().length === 0
                );
            }, undefined, {
                timeout: 45000
            });
            console.log("Detail page data loaded successfully.");
        } catch (error) {
            if (!isTimeoutError(error)) {
                throw error;
            }
            console.warn(
                "Detail page data did not finish loading before the timeout. " +
                "Capturing the rendered page as-is."
            );
        }
    }

    if (options.waitForDashboardData) {
        console.log("Waiting for Client dashboard data to load...");

        try {
            await page.waitForLoadState("networkidle", {
                timeout: 10000
            });
        } catch (error) {
            if (!isTimeoutError(error)) {
                throw error;
            }
            console.warn(
                "Client dashboard requests did not reach network idle. " +
                "Waiting for dashboard placeholders to disappear."
            );
        }

        try {
            await page.waitForFunction(() => {
                const placeholders = Array.from(document.querySelectorAll(
                    "[class*='skeleton' i], [class*='shimmer' i], " +
                    "[class*='placeholder' i]"
                ));

                return !placeholders.some(element => {
                    const style = window.getComputedStyle(element);
                    return (
                        style.display !== "none" &&
                        style.visibility !== "hidden" &&
                        Number.parseFloat(style.opacity) !== 0 &&
                        element.getClientRects().length > 0
                    );
                });
            }, null, {
                timeout: 45000,
                polling: 250
            });
            console.log("Client dashboard data loaded successfully.");
        } catch (error) {
            if (!isTimeoutError(error)) {
                throw error;
            }
            console.warn(
                "Dashboard placeholders still visible. Capturing as-is."
            );
        }
    }

    if (options.waitForStableContent) {
        try {
            await page.waitForFunction(() => {
                const body = document.body;
                if (!body) {
                    return false;
                }

                const text = body.innerText.trim();
                const loading = Array.from(document.querySelectorAll(
                    "[aria-busy='true'], [role='progressbar'], " +
                    ".page-skeleton, .main-loader, " +
                    "[class*='spinner' i], [class*='loading' i], " +
                    "[class*='loader' i], .fa-spin"
                )).some(element => {
                    const style = window.getComputedStyle(element);
                    return (
                        style.display !== "none" &&
                        style.visibility !== "hidden" &&
                        Number.parseFloat(style.opacity) !== 0 &&
                        element.getClientRects().length > 0
                    );
                });

                const now = Date.now();
                const previous = window.__crawlerPageStabilityState;
                if (loading || !text || !previous || previous.text !== text) {
                    window.__crawlerPageStabilityState = { text, since: now };
                    return false;
                }

                return now - previous.since >= 1000;
            }, null, {
                timeout: options.stableContentTimeout || 45000,
                polling: 250
            });
        } catch (error) {
            if (!isTimeoutError(error)) {
                throw error;
            }
            console.warn(
                "Page content did not stabilize before the timeout. " +
                "Capturing the rendered page as-is."
            );
        }
    }
}

async function captureScreenshot(target, screenshotOptions, options = {}) {
    const page = typeof target.url === "function"
        ? target
        : target.page();
    const redaction = await getScreenshotRedaction(page);
    const captureOptions = {
        ...screenshotOptions,
        ...redaction,
        ...(screenshotOptions.mask && redaction.mask
            ? { mask: [...screenshotOptions.mask, ...redaction.mask] }
            : {})
    };

    if (!options.allowFontFallback) {
        return target.screenshot(captureOptions);
    }

    try {
        return await target.screenshot({
            ...captureOptions,
            timeout: 5000
        });
    } catch (error) {
        if (
            !isTimeoutError(error) ||
            !/waiting for fonts to load/i.test(error.message || "")
        ) {
            throw error;
        }

        console.warn(
            "Screenshot font loading timed out. Retrying without waiting " +
            "for web fonts."
        );

        const previousFontWaitSetting =
            process.env.PW_TEST_SCREENSHOT_NO_FONTS_READY;
        process.env.PW_TEST_SCREENSHOT_NO_FONTS_READY = "1";
        try {
            return await target.screenshot({
                ...captureOptions,
                timeout: 30000
            });
        } finally {
            if (previousFontWaitSetting === undefined) {
                delete process.env.PW_TEST_SCREENSHOT_NO_FONTS_READY;
            } else {
                process.env.PW_TEST_SCREENSHOT_NO_FONTS_READY =
                    previousFontWaitSetting;
            }
        }
    }
}

async function saveScreenshot(page, destination, options = {}) {
    const directory = path.dirname(destination);

    // Create screenshot folder if it does not exist.
    fs.mkdirSync(directory, { recursive: true });

    // Readiness is handled before extraction; screenshots should not incur a
    // second long load wait for late fonts, analytics, or other resources.
    await acceptCookieConsent(page);

    const scrollPosition = options.resetScrollToTop
        ? await page.evaluate(() => {
            const position = { x: window.scrollX, y: window.scrollY };
            window.scrollTo(0, 0);
            return position;
        })
        : null;

    try {
        if (scrollPosition) {
            await page.evaluate(() => new Promise(resolve => {
                requestAnimationFrame(() => requestAnimationFrame(resolve));
            }));
        }

        await captureScreenshot(page, {
            path: destination,
            fullPage: false,
            animations: "disabled"
        }, options);
    } finally {
        if (scrollPosition) {
            await page.evaluate(
                ({ x, y }) => window.scrollTo(x, y),
                scrollPosition
            );
        }
    }

    console.log(`Screenshot saved: ${destination}`);
}

function shouldCaptureFormScreenshots(outputConfig, site) {
    const cfg = outputConfig.formScreenshots || {};
    return (
        outputConfig.saveScreenshots !== false &&
        cfg.enabled !== false &&
        !(cfg.excludeSites || ["admin"]).includes(site.id)
    );
}

// Takes extra screenshots for forms that were NOT fully visible in the
// viewport screenshot already saved. Forms that fit in that first screenshot
// add nothing; forms that become visible together share one extra screenshot.
async function captureFormScreenshots(page, screenshotPath, options = {}) {
    const seen = options.seen || new Set();
    const keyPrefix = options.keyPrefix || new URL(page.url()).pathname;
    const directory = path.dirname(screenshotPath);
    const saved = [];

    const forms = await page.evaluate(() => {
        document.querySelectorAll("[data-crawler-form]")
            .forEach(element => element.removeAttribute("data-crawler-form"));

        const isVisible = element => {
            const rect = element.getBoundingClientRect();
            const style = window.getComputedStyle(element);
            return (
                rect.width > 0 &&
                rect.height > 0 &&
                style.display !== "none" &&
                style.visibility !== "hidden"
            );
        };

        const found = [];
        document.querySelectorAll("form, [role='form']").forEach(form => {
            if (form.closest(
                "footer, [role='contentinfo'], .modal, " +
                "[role='dialog'], [aria-modal='true']"
            )) {
                return;
            }
            if (!isVisible(form)) {
                return;
            }

            const fields = Array.from(
                form.querySelectorAll("input, select, textarea")
            ).filter(field => field.type !== "hidden" && isVisible(field));
            if (fields.length === 0) {
                return;
            }

            const id = found.length;
            form.setAttribute("data-crawler-form", String(id));
            found.push({
                id,
                name: form.id ||
                    form.getAttribute("name") ||
                    form.getAttribute("aria-label") || "",
                signature: [
                    form.getAttribute("action") || "",
                    form.id || "",
                    fields.map(f => f.name || f.id || f.type).join(",")
                ].join("|")
            });
        });
        return found;
    });

    // Forms already handled on this page path (e.g. same form under every tab).
    const pending = forms.filter(
        form => !seen.has(`${keyPrefix}|${form.signature}`)
    );
    forms.forEach(form => seen.add(`${keyPrefix}|${form.signature}`));

    const measure = form => page
        .locator(`[data-crawler-form="${form.id}"]`)
        .evaluate(element => {
            const rect = element.getBoundingClientRect();
            return {
                inView:
                    rect.top >= -2 &&
                    rect.left >= -2 &&
                    rect.bottom <= window.innerHeight + 2 &&
                    rect.right <= window.innerWidth + 2,
                tall: rect.height > window.innerHeight - 40
            };
        });

    const handled = new Set();

    for (const form of pending) {
        if (handled.has(form.id)) {
            continue;
        }

        const state = await measure(form);
        if (state.inView) {
            handled.add(form.id);   // already visible in the first screenshot
            continue;
        }

        const fileName = `form-${saved.length + 1}` +
            (form.name
                ? `-${form.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 30)}`
                : "") +
            ".png";
        const destination = path.join(directory, fileName);
        const locator = page.locator(`[data-crawler-form="${form.id}"]`);

        try {
            // Always capture the page viewport so the form retains its page
            // context. Tall forms are aligned to the top of the viewport.
            await locator.evaluate((element, tall) => element.scrollIntoView({
                block: tall ? "start" : "center",
                inline: "nearest"
            }), state.tall);
            await page.waitForTimeout(300);
            await captureScreenshot(page, {
                path: destination,
                fullPage: false,
                animations: "disabled"
            }, options);
            handled.add(form.id);

            // Other forms in the viewport are covered by this same screenshot.
            for (const other of pending) {
                if (!handled.has(other.id) && (await measure(other)).inView) {
                    handled.add(other.id);
                }
            }
            saved.push(fileName);
            console.log(`Form screenshot saved: ${destination}`);
        } catch (error) {
            console.warn(`Form screenshot failed (${fileName}): ${error.message}`);
        }
    }

    await page.evaluate(() => {
        document.querySelectorAll("[data-crawler-form]")
            .forEach(element => element.removeAttribute("data-crawler-form"));
        if (window.scrollY !== 0) {
            window.scrollTo(0, 0);
        }
    }).catch(() => {});

    return saved;
}

module.exports = {
    waitForPageReady,
    saveScreenshot,
    captureFormScreenshots,
    shouldCaptureFormScreenshots
};
