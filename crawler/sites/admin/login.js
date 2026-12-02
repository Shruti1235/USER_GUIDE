
const path = require("path");
const { extractPageData } = require("../../common/dataExtractor");
const { saveScreenshot, waitForPageReady } = require("../../common/screenshot");
const { savePageOutput } = require("../../common/outputManager");
const {
    capturePasswordRecoveryPage
} = require("../../common/authManager");
const {
    ADMIN_CHROME_SELECTORS,
    closeAdminProductMenuIfOpen
} = require("./adminChrome");

let initialNavigationPageNumber = 1;

async function saveAdminPage(page, site, outputConfig, label) {
    await closeAdminProductMenuIfOpen(page);
    await site.navigationTracker?.observeNavigation(page);
    const outputRoot = path.resolve(
        process.cwd(),
        outputConfig.folder || "output"
    );
    const pageData = await extractPageData(page, {
        excludeSelectors: ADMIN_CHROME_SELECTORS
    });
    pageData.pageInfo.url = page.url();
    pageData.captureLabel = label;

    const outputPaths = savePageOutput({
        outputRoot,
        siteId: site.id,
        pageNumber: initialNavigationPageNumber++,
        pageData,
        folderName: label,
        saveJson: outputConfig.saveIndividualJson,
        outputFolder: "login",
        screenshotsEnabled: outputConfig.saveScreenshots,
        navigationTracker: site.navigationTracker,
        navigationContext: {
            captureType: "page",
            label
        }
    });

    if (outputConfig.saveScreenshots) {
        await saveScreenshot(page, outputPaths.screenshotPath);
    }
}

async function clickFirst(page, selectors) {
    for (const selector of selectors) {
        const locator = page.locator(selector).first();
        if (await locator.count()) {
            if (await locator.isVisible().catch(() => false)) {
                await locator.click();
                return true;
            }
        }
    }
    return false;
}

async function loginAdmin(page, site, crawlerConfig, outputConfig) {
    console.log("\n========== ADMIN LOGIN ==========");
    const homepageUrl = "https://platform.nlproducts.net/";
    site.navigationTracker?.recordNavigation({
        toUrl: homepageUrl,
        actionType: "landing-page",
        navigationMethod: "page.goto",
        observedOnly: true
    });
    await page.goto(homepageUrl, {
        waitUntil: crawlerConfig.waitUntil,
        timeout: crawlerConfig.timeout
    });
    await waitForPageReady(page);
    await saveAdminPage(page, site, outputConfig, "homepage");

    const homepageBeforeSignUp = page.url();
    const signUpClicked = await clickFirst(page, [
        "a[href*='/sign-up']",
        "button:has-text('Sign Up')",
        "a:has-text('Sign Up')"
    ]);
    if (!signUpClicked) {
        throw new Error("Admin: Could not locate the Sign Up control.");
    }
    await page.waitForLoadState("load", { timeout: crawlerConfig.timeout });
    await waitForPageReady(page);
    site.navigationTracker?.recordNavigation({
        fromUrl: homepageBeforeSignUp,
        toUrl: page.url(),
        actionType: "authentication",
        navigationMethod: "click",
        triggerText: "Sign Up",
        elementType: "link-or-button",
        observedOnly: true
    });
    await saveAdminPage(page, site, outputConfig, "sign-up");

    const signupUrl = page.url();
    const loginClicked = await clickFirst(page, [
        "a[href*='/login']",
        "button:has-text('Login')",
        "a:has-text('Login')",
        "button:has-text('Sign In')",
        "a:has-text('Sign In')"
    ]);
    if (!loginClicked) {
        throw new Error("Admin: Could not locate the Login control.");
    }
    await page.waitForLoadState("load", { timeout: crawlerConfig.timeout });
    await waitForPageReady(page);
    site.navigationTracker?.recordNavigation({
        fromUrl: signupUrl,
        toUrl: page.url(),
        actionType: "authentication",
        navigationMethod: "click",
        triggerText: "Login",
        elementType: "link-or-button",
        observedOnly: true
    });
    await saveAdminPage(page, site, outputConfig, "login");
    await capturePasswordRecoveryPage(
        page,
        site,
        crawlerConfig,
        outputConfig
    );

    const auth = site.auth;
    await page.locator(auth.usernameSelector).waitFor({
        state: "visible",
        timeout: crawlerConfig.timeout
    });
    const loginPageUrl = page.url();
    await page.locator(auth.usernameSelector).fill(auth.username);
    await page.locator(auth.passwordSelector).fill(auth.password);

    await Promise.all([
        page.waitForURL(
            url => url.pathname === auth.successUrlPath,
            { timeout: crawlerConfig.timeout }
        ),
        page.locator(auth.submitSelector).click()
    ]);

    site.navigationTracker?.recordNavigation({
        fromUrl: loginPageUrl,
        toUrl: page.url(),
        actionType: "authentication-redirect",
        navigationMethod: "authentication",
        triggerText: "Login",
        elementType: "button",
        observedOnly: true
    });
    await waitForPageReady(page);
    console.log("Admin login process completed.");
    return page.url();
}

module.exports = {
    loginAdmin
};
