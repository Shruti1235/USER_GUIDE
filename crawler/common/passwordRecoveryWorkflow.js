const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");

const { extractPageData } = require("./dataExtractor");
const { saveScreenshot, waitForPageReady } = require("./screenshot");
const { savePageOutput } = require("./outputManager");

function cleanUrl(value) {
    try {
        const url = new URL(value);
        url.search = "";
        url.hash = "";
        return url.href;
    } catch {
        return value;
    }
}

function sanitizeWorkflowData(value, key = "") {
    if (Array.isArray(value)) {
        return value.map(item => sanitizeWorkflowData(item, key));
    }
    if (value && typeof value === "object") {
        return Object.fromEntries(Object.entries(value).map(([childKey, childValue]) => [
            childKey,
            sanitizeWorkflowData(childValue, childKey)
        ]));
    }
    if (typeof value !== "string") {
        return value;
    }
    if (/url|href|canonical|src/i.test(key)) {
        return cleanUrl(value);
    }
    return value.replace(/https?:\/\/[^\s"'<>]+/gi, cleanUrl);
}

function getManualScreenshot(siteId, step) {
    const directory = path.resolve(
        process.cwd(),
        "manual-input",
        siteId,
        "forgot-password"
    );
    const candidates = step === "reset-email"
        ? ["004-reset-email.png", "reset-email.png"]
        : [
            "005-reset-password-page.png",
            "005-reset-link.png",
            "reset-password-page.png"
        ];
    const filename = candidates.find(candidate =>
        fs.existsSync(path.join(directory, candidate))
    );
    return filename ? {
        directory,
        filename,
        filePath: path.join(directory, filename)
    } : null;
}

function readScreenshotText(filePath) {
    try {
        const result = spawnSync("tesseract", [filePath, "stdout"], {
            encoding: "utf8",
            windowsHide: true
        });
        if (result.error || result.status !== 0) {
            return { available: false, text: "" };
        }
        return {
            available: true,
            text: (result.stdout || "").replace(/https?:\/\/[^\s"'<>]+/gi, cleanUrl).trim()
        };
    } catch {
        return { available: false, text: "" };
    }
}

function createManualScreenshotData(site, filename, ocr) {
    return {
        pageInfo: {
            url: `manual-input://${site.id}/forgot-password/${filename}`,
            title: filename,
            language: null
        },
        seo: {},
        pageText: ocr.text,
        headings: [],
        paragraphs: [],
        navigation: [],
        sections: [],
        links: [],
        clickableElements: [],
        forms: [],
        inputs: [],
        images: [],
        tables: [],
        faqs: [],
        accessibility: {},
        structuredData: [],
        captureLabel: filename.replace(/\.png$/i, ""),
        manualInput: {
            filename,
            ocr: {
                available: ocr.available,
                extractedText: ocr.text
            }
        }
    };
}

async function saveWorkflowStep({
    page,
    site,
    outputConfig,
    label,
    pageNumber,
    pageData,
    sourceScreenshot,
    sourceScreenshotOutputName,
    flow
}) {
    const data = sanitizeWorkflowData(pageData);
    data.captureLabel = label;
    if (data.pageInfo?.url && !data.pageInfo.url.startsWith("manual-input://")) {
        data.pageInfo.url = cleanUrl(data.pageInfo.url);
    }
    const outputRoot = path.resolve(
        process.cwd(),
        outputConfig.folder || "output"
    );
    const paths = savePageOutput({
        outputRoot,
        siteId: site.id,
        pageNumber,
        pageData: data,
        outputFolder: "forgot-password",
        saveJson: outputConfig.saveIndividualJson,
        screenshotsEnabled: outputConfig.saveScreenshots,
        navigationTracker: site.navigationTracker,
        navigationContext: {
            captureType: "page",
            navigationType: "password-recovery",
            label
        }
    });

    if (sourceScreenshot) {
        fs.copyFileSync(sourceScreenshot, path.join(
            paths.pageFolder,
            sourceScreenshotOutputName || path.basename(sourceScreenshot)
        ));
    } else if (page && outputConfig.saveScreenshots) {
        await saveScreenshot(page, paths.screenshotPath, {
            allowFontFallback: true
        });
        if (label === "reset-password") {
            fs.copyFileSync(
                paths.screenshotPath,
                path.join(paths.pageFolder, "004-reset-password.png")
            );
        }
    }
    flow?.push({
        step: label,
        folder: path.basename(paths.pageFolder),
        path: `forgot-password/${path.basename(paths.pageFolder)}`,
        inputScreenshot: sourceScreenshot
            ? path.basename(sourceScreenshot)
            : null
    });
    return paths;
}

async function capturePageStep(page, site, crawlerConfig, outputConfig, label, pageNumber, flow) {
    await waitForPageReady(page, { waitForStableContent: true });
    const pageData = await extractPageData(page);
    return saveWorkflowStep({
        page,
        site,
        outputConfig,
        label,
        pageNumber,
        pageData,
        flow
    });
}

async function submitRecoveryRequest(page, email) {
    const emailInputs = page.locator(
        "input[type='email'], input[name*='email' i], input[id*='email' i], " +
        "input[name='username'], input[type='text']"
    );
    let emailEntered = false;
    for (let index = 0; index < await emailInputs.count(); index++) {
        const input = emailInputs.nth(index);
        if (await input.isVisible().catch(() => false) &&
            await input.isEnabled().catch(() => false)) {
            await input.fill(email);
            emailEntered = true;
            break;
        }
    }

    if (!emailEntered) {
        console.warn("Forgot Password page has no visible email field; not submitting the form.");
        return false;
    }

    const submitSelectors = [
        "button[type='submit']",
        "input[type='submit']",
        "button:has-text('Send')",
        "button:has-text('Submit')",
        "button:has-text('Reset Password')"
    ];
    for (const selector of submitSelectors) {
        const submit = page.locator(selector).first();
        if (await submit.count() && await submit.isVisible().catch(() => false)) {
            await submit.click();
            return true;
        }
    }
    console.warn("Forgot Password page has no visible submit control.");
    return false;
}

async function processManualScreenshot(page, site, outputConfig, step, pageNumber, flow) {
    const screenshot = getManualScreenshot(site.id, step);
    if (!screenshot || !fs.statSync(screenshot.filePath).isFile()) {
        console.log(`${site.name}: No manual ${step} screenshot found; skipping it.`);
        return;
    }
    const ocr = readScreenshotText(screenshot.filePath);
    if (!ocr.available) {
        console.log(`${site.name}: Tesseract unavailable; saving ${screenshot.filename} without OCR text.`);
    }
    const label = step;
    await saveWorkflowStep({
        page,
        site,
        outputConfig,
        label,
        pageNumber,
        pageData: createManualScreenshotData(site, screenshot.filename, ocr),
        sourceScreenshot: screenshot.filePath,
        sourceScreenshotOutputName: `${String(pageNumber).padStart(3, "0")}-${label}.png`,
        flow
    });
}

async function captureConfiguredResetPage(page, site, crawlerConfig, outputConfig, flow) {
    const prefix = site.id.toUpperCase();
    const resetUrl = process.env[`${prefix}_RESET_PASSWORD_URL`];
    if (!resetUrl) {
        console.log(`${site.name}: Reset-page step skipped; ${prefix}_RESET_PASSWORD_URL is not configured.`);
        return;
    }

    await page.goto(resetUrl, {
        waitUntil: crawlerConfig.waitUntil,
        timeout: crawlerConfig.timeout
    });
    await capturePageStep(
        page,
        site,
        crawlerConfig,
        outputConfig,
        "reset-password",
        4,
        flow
    );
    return true;
}

// runPasswordRecoveryWorkflow function ko is version se replace karein:
async function runPasswordRecoveryWorkflow(page, site, crawlerConfig, outputConfig, callbacks = {}) {
    const recoveryHref = await page.locator("a[href]").evaluateAll(anchors => {
        const anchor = anchors.find(candidate =>
            /forgot|reset[\s_-]*(?:password|credentials)/i.test([
                candidate.innerText,
                candidate.getAttribute("aria-label"),
                candidate.title,
                candidate.href
            ].filter(Boolean).join(" "))
        );
        return anchor?.href || null;
    });
    if (!recoveryHref) {
        return false;
    }

    const loginUrl = page.url();
    const prefix = site.id.toUpperCase();
    const resetEmail = process.env[`${prefix}_FORGOT_PASSWORD_EMAIL`] || site.auth.username;
    const resetUrlConfigured = Boolean(process.env[`${prefix}_RESET_PASSWORD_URL`]);
    const flow = [];
    let status = "completed";
    console.log(`${site.name}: Crawling Forgot Password workflow...`);

    try {
        await page.goto(recoveryHref, {
            waitUntil: crawlerConfig.waitUntil,
            timeout: crawlerConfig.timeout
        });
        await capturePageStep(page, site, crawlerConfig, outputConfig, "forgot-password", 1, flow);

        if (resetUrlConfigured) {
            const outputRoot = path.resolve(
                process.cwd(),
                outputConfig.folder || "output"
            );
            const priorEmailStep = path.join(
                outputRoot,
                site.id,
                "forgot-password",
                "002-email-submitted"
            );
            if (fs.existsSync(priorEmailStep)) {
                flow.push({
                    step: "email-submitted",
                    folder: "002-email-submitted",
                    path: "forgot-password/002-email-submitted",
                    reused: true
                });
            }
            console.log(`${site.name}: Using the configured reset URL without requesting another reset email.`);
        } else {
            const submitted = await submitRecoveryRequest(page, resetEmail);
            if (submitted) {
                callbacks.onEmailSubmitted?.();
            }
            await waitForPageReady(page, { waitForStableContent: true });
            await capturePageStep(page, site, crawlerConfig, outputConfig, "email-submitted", 2, flow);
        }

        await processManualScreenshot(page, site, outputConfig, "reset-email", 3, flow);
        const passwordResetPageCaptured = await captureConfiguredResetPage(
            page,
            site,
            crawlerConfig,
            outputConfig,
            flow
        );
        if (!passwordResetPageCaptured) {
            await processManualScreenshot(
                page,
                site,
                outputConfig,
                "reset-password",
                4,
                flow
            );
        }
        callbacks.onWorkflowCompleted?.();
        return true;
    } catch (error) {
        status = "incomplete";
        const message = error?.message || String(error);
        console.warn(`${site.name}: Password recovery workflow could not be completed: ${message}`);
        return false;
    } finally {
        try {
            await page.goto(loginUrl, {
                waitUntil: crawlerConfig.waitUntil,
                timeout: crawlerConfig.timeout
            });
            await waitForPageReady(page);
        } finally {
            const outputRoot = path.resolve(
                process.cwd(),
                outputConfig.folder || "output"
            );
            const flowPath = path.join(
                outputRoot,
                site.id,
                "forgot-password",
                "forgot-password-flow.json"
            );
            fs.mkdirSync(path.dirname(flowPath), { recursive: true });
            fs.writeFileSync(flowPath, JSON.stringify({
                siteId: site.id,
                loginUrl: cleanUrl(loginUrl),
                status,
                steps: flow
            }, null, 2), "utf8");
            console.log(`Password recovery flow saved: ${flowPath}`);
        }
    }
}

module.exports = {
    runPasswordRecoveryWorkflow
};
