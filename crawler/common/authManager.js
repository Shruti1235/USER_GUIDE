
const path = require("path");

const { extractPageData } = require("./dataExtractor");
const { saveScreenshot, waitForPageReady } = require("./screenshot");
const { savePageOutput } = require("./outputManager");

async function capturePasswordRecoveryPage(
    page,
    site,
    crawlerConfig,
    outputConfig
) {
    const recoveryHref = await page.locator("a[href]").evaluateAll(anchors => {
        const recoveryLink = anchors.find(anchor =>
            /forgot|reset[\s_-]*(?:password|credentials)/i.test([
                anchor.innerText,
                anchor.getAttribute("aria-label"),
                anchor.title,
                anchor.href
            ].filter(Boolean).join(" "))
        );
        return recoveryLink?.href || null;
    });

    if (!recoveryHref) {
        return false;
    }

    const loginUrl = page.url();
    console.log(`${site.name}: Capturing password recovery page...`);

    try {
        await page.goto(recoveryHref, {
            waitUntil: crawlerConfig.waitUntil,
            timeout: crawlerConfig.timeout
        });
        await waitForPageReady(page, { waitForStableContent: true });

        const pageData = await extractPageData(page);
        const savedUrl = new URL(page.url());
        for (const parameter of [
            "tab_id", "client_data", "session_code", "execution",
            "code", "state"
        ]) {
            savedUrl.searchParams.delete(parameter);
        }
        pageData.pageInfo.url = savedUrl.href;
        pageData.captureLabel = "forgot-password";

        const outputRoot = path.resolve(
            process.cwd(),
            outputConfig.folder || "output"
        );
        const outputPaths = savePageOutput({
            outputRoot,
            siteId: site.id,
            pageNumber: 0,
            pageData,
            outputFolder: "login",
            saveJson: outputConfig.saveIndividualJson,
            screenshotsEnabled: outputConfig.saveScreenshots,
            navigationTracker: site.navigationTracker,
            navigationContext: {
                captureType: "page",
                navigationType: "password-recovery",
                navigationMethod: "crawler-discovered-link"
            }
        });

        if (outputConfig.saveScreenshots) {
            await saveScreenshot(page, outputPaths.screenshotPath, {
                allowFontFallback: true
            });
        }
        return true;
    } catch (error) {
        const message = error?.message || String(error);
        console.warn(
            `${site.name}: Could not capture password recovery page: ${message}`
        );
        return false;
    } finally {
        await page.goto(loginUrl, {
            waitUntil: crawlerConfig.waitUntil,
            timeout: crawlerConfig.timeout
        });
        await waitForPageReady(page);
    }
}

async function captureLoginPage(page, site, outputConfig) {
    console.log(`${site.name}: Capturing login page...`);

    const outputRoot = path.resolve(
        process.cwd(),
        outputConfig.folder || "output"
    );

    // Extract login page information
    await site.navigationTracker?.observeNavigation(page);
    const pageData = await extractPageData(page);

    pageData.pageInfo.url = page.url();
    pageData.captureLabel = "login";
    const outputPaths = savePageOutput({
        outputRoot,
        siteId: site.id,
        pageNumber: 1,
        pageData,
        outputFolder: "login",
        saveJson: outputConfig.saveIndividualJson,
        screenshotsEnabled: outputConfig.saveScreenshots,
        navigationTracker: site.navigationTracker,
        navigationContext: {
            captureType: "page",
            navigationType: "authentication",
            navigationMethod: "page.goto"
        }
    });

    if (outputConfig.saveScreenshots) {
        await saveScreenshot(page, outputPaths.screenshotPath);
    }
}

async function loginWebsite(page, site, crawlerConfig, outputConfig) {
    const auth = site.auth;

    if (!auth.enabled) {
        console.log(`${site.name}: Authentication not required.`);

        await page.goto(site.crawlStartUrl, {
            waitUntil: crawlerConfig.waitUntil,
            timeout: crawlerConfig.timeout
        });

        return;
    }

    console.log(`${site.name}: Opening login page...`);

    site.navigationTracker?.recordNavigation({
        toUrl: site.loginUrl,
        actionType: "authentication",
        navigationMethod: "page.goto",
        triggerText: "Login",
        elementType: "form",
        observedOnly: true
    });
    await page.goto(site.loginUrl, {
        waitUntil: crawlerConfig.waitUntil,
        timeout: crawlerConfig.timeout
    });

    await page.locator(auth.usernameSelector).waitFor({
        state: "visible",
        timeout: crawlerConfig.timeout
    });

    // Capture login page before entering credentials
    await captureLoginPage(page, site, outputConfig);
    await capturePasswordRecoveryPage(
        page,
        site,
        crawlerConfig,
        outputConfig
    );

    const initialUrl = page.url();

    console.log(`${site.name}: Entering login credentials...`);

    await page.locator(auth.usernameSelector).fill(auth.username);
    await page.locator(auth.passwordSelector).fill(auth.password);

    if (auth.successUrlPath) {
        // Admin: wait for the expected post-login URL
        await Promise.all([
            page.waitForURL(
                url => url.pathname === auth.successUrlPath,
                { timeout: crawlerConfig.timeout }
            ),
            page.locator(auth.submitSelector).click()
        ]);
    } else {
        // Client: wait for URL change or login form disappearance
        await Promise.all([
            Promise.any([
                page.waitForURL(
                    url => url.href !== initialUrl,
                    { timeout: crawlerConfig.timeout }
                ),
                page.locator(auth.usernameSelector).waitFor({
                    state: "hidden",
                    timeout: crawlerConfig.timeout
                })
            ]),
            page.locator(auth.submitSelector).click()
        ]);
    }

    site.navigationTracker?.recordNavigation({
        fromUrl: initialUrl,
        toUrl: page.url(),
        actionType: "authentication-redirect",
        navigationMethod: "authentication",
        triggerText: "Login",
        elementType: "button",
        observedOnly: true
    });
    await site.navigationTracker?.observeNavigation(page);

    console.log(`${site.name}: Login successful.`);
    console.log(`${site.name}: Post-login URL: ${page.url()}`);

    // Automatically use the post-login URL as the crawl start URL
    site.crawlStartUrl = page.url();
    site.parsedStartUrl = new URL(site.crawlStartUrl);

    console.log(`${site.name}: Ready to start crawling.`);
}

module.exports = {
    loginWebsite,
    capturePasswordRecoveryPage
};
