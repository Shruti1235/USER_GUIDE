const fs = require("fs");
const path = require("path");
const { acceptCookieConsent } = require("./cookieConsent");

function isTimeoutError(error) {
    return error && error.name === "TimeoutError";
}

async function waitForPageReady(page) {
    // The crawler may navigate only until domcontentloaded; wait for the full
    // document load before extracting data or taking a screenshot.
    await page.waitForLoadState("load", {
        timeout: 30000
    });
    await acceptCookieConsent(page);

    const currentUrl = page.url();
    const pathname = new URL(currentUrl).pathname;

    const isDataListingPage = /^\/data\/[^/]+\/?$/.test(pathname);
    const isDataDetailPage =
        /^\/data\/[^/]+\/[^/]+(?:\/[^/]+)?\/?$/.test(pathname);

    if (isDataListingPage) {
        console.log(`Data page detected: ${currentUrl}`);
        console.log("Waiting for table data to load...");

        // Poll table readiness directly so unrelated requests cannot delay capture.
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

            }, {
                timeout: 45000
            });
        } catch (error) {
            if (!isTimeoutError(error)) {
                throw error;
            }
            tableReady = false;
            console.warn(
                "Table data did not finish loading before the timeout. " +
                "Capturing the fully loaded page as-is."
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
            }, {
                timeout: 45000
            });
            console.log("Detail page data loaded successfully.");
        } catch (error) {
            if (!isTimeoutError(error)) {
                throw error;
            }
            console.warn(
                "Detail page data did not finish loading before the timeout. " +
                "Capturing the fully loaded page as-is."
            );
        }
    }
}

async function saveScreenshot(page, destination, options = {}) {
    const directory = path.dirname(destination);

    // Create screenshot folder if it does not exist.
    fs.mkdirSync(directory, { recursive: true });

    // The full page readiness check runs before extraction in the crawler.
    // Keep this guard for screenshots captured by other callers.
    await page.waitForLoadState("load", {
        timeout: 30000
    });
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

        await page.screenshot({
            path: destination,
            fullPage: false,
            animations: "disabled"
        });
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
            if (state.tall) {
                // Taller than the viewport: capture the whole form element.
                await locator.screenshot({
                    path: destination,
                    animations: "disabled"
                });
                handled.add(form.id);
            } else {
                await locator.evaluate(element => element.scrollIntoView({
                    block: "center",
                    inline: "nearest"
                }));
                await page.waitForTimeout(300);
                await page.screenshot({
                    path: destination,
                    fullPage: false,
                    animations: "disabled"
                });
                handled.add(form.id);

                // Any other pending form now fully visible shares this screenshot.
                for (const other of pending) {
                    if (!handled.has(other.id) && (await measure(other)).inView) {
                        handled.add(other.id);
                    }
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