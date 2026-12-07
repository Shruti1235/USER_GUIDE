const path = require("path");

const { extractPageData } = require("./dataExtractor");
const { saveScreenshot } = require("./screenshot");
const { savePageOutput } = require("./outputManager");
const { runPasswordRecoveryWorkflow } = require("./passwordRecoveryWorkflow");
const { decideForgotPassword } = require("../sitemap/crawlState");
const { attachForgotPasswordCallbacks } = require("../sitemap/siteSitemapRunner");

async function capturePasswordRecoveryPage(
    page,
    site,
    crawlerConfig,
    outputConfig
) {
    const outputRoot = path.resolve(
        process.cwd(),
        outputConfig.folder || "output"
    );
    const decision = decideForgotPassword(
        site,
        outputRoot,
        crawlerConfig.incremental?.forgotPasswordCooldownMinutes
    );
    if (!decision.run) {
        console.log(
            `${site.name}: Forgot Password workflow skipped (${decision.reason}). ` +
            "Run with --forgot to do it again."
        );
        return false;
    }
    console.log(`${site.name}: Running Forgot Password workflow (${decision.reason}).`);

    return runPasswordRecoveryWorkflow(
        page,
        site,
        crawlerConfig,
        outputConfig,
        attachForgotPasswordCallbacks(site)
    );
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