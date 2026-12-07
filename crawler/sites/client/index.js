<<<<<<< HEAD

const path = require("path");
=======
>>>>>>> b454b7cf685dc6f58144e59307d4787fce1e878b
const {
    loadConfig,
    resolveWebsiteConfig
} = require("../../common/configLoader");

const { createBrowser } = require("../../common/browserManager");
const { loginClient } = require("./login");
const { crawlWebsite } = require("../../common/crawlerEngine");
const { createNavigationTracker } = require("../../navigationTracker");
const { clientCrawlHooks } = require("./crawlHooks");
const {
<<<<<<< HEAD
    organizeClientWorkflowOutput,
    startClientWorkflowOutputOrganizer
} = require("./workflowOutput");

function installClientNavigationRetry(page) {
    const goto = page.goto.bind(page);
    page.goto = async (url, options) => {
        for (let attempt = 1; ; attempt++) {
            try {
                return await goto(url, options);
            } catch (error) {
                const message = error?.message || String(error);
                const transientNavigationError =
                    /net::ERR_(?:NAME_NOT_RESOLVED|NETWORK_CHANGED|INTERNET_DISCONNECTED|CONNECTION_RESET|CONNECTION_CLOSED)/i.test(message) ||
                    /Timeout \d+ms exceeded/i.test(message);
                if (attempt >= 2 || !transientNavigationError) throw error;
                console.warn(
                    `Client navigation failed temporarily; retrying once: ${url} (${message})`
                );
                await page.waitForTimeout(1000);
            }
        }
    };
}
=======
    initSiteStateContext,
    runWithSitemapSupport
} = require("../../sitemap/siteSitemapRunner");
>>>>>>> b454b7cf685dc6f58144e59307d4787fce1e878b

async function runClientCrawler(cliOptions = {}) {
    const config = loadConfig();

    const clientSite = config.websites.find(
        site => site.id === "client"
    );

    if (!clientSite) {
        throw new Error("Client website configuration not found.");
    }

    const site = resolveWebsiteConfig(clientSite);
    site.navigationTracker = createNavigationTracker(
        site.id,
        config.output.folder,
        site
    );

    const { releaseLock } = initSiteStateContext(
        site,
        config.crawler,
        config.output,
        cliOptions
    );

    let browser;
    let stopOutputOrganizer;

    try {
        console.log("\n========== CLIENT CRAWLER ==========");

        const browserData = await createBrowser(
            config.browser,
            site.parsedStartUrl.origin
        );

        browser = browserData.browser;

        await loginClient(
            browserData.page,
            site,
            config.crawler,
            config.output,
            cliOptions
        );
        installClientNavigationRetry(browserData.page);

<<<<<<< HEAD
        // Step 2: Crawl from the detected post-login URL
        const outputRoot = path.resolve(
            process.cwd(),
            config.output.folder || "output"
        );
        site.clientOutputConfig = { outputRoot };
        site.clientWorkflowRunStartedAt = Date.now();
        stopOutputOrganizer = startClientWorkflowOutputOrganizer({
            outputRoot,
            navigationTracker: site.navigationTracker,
            site,
            screenshotsEnabled: config.output.saveScreenshots !== false
        });

        await crawlWebsite({
=======
        await runWithSitemapSupport({
>>>>>>> b454b7cf685dc6f58144e59307d4787fce1e878b
            page: browserData.page,
            site,
            crawlerConfig: config.crawler,
            outputConfig: config.output,
            siteHooks: clientCrawlHooks,
            cliOptions,
            runDefaultCrawl: (incrementalContext) => crawlWebsite({
                page: browserData.page,
                site,
                crawlerConfig: config.crawler,
                outputConfig: config.output,
                siteHooks: clientCrawlHooks,
                incrementalContext
            })
        });
    } finally {
        try {
            if (browser) {
                await browser.close();
                console.log("Client browser closed.");
            }
        } finally {
            try {
<<<<<<< HEAD
                stopOutputOrganizer?.();
                organizeClientWorkflowOutput({
                    outputRoot: path.resolve(process.cwd(), config.output.folder || "output"),
                    navigationTracker: site.navigationTracker,
                    site
                });
            } catch (error) {
                console.warn(`Client workflow output organization failed: ${error.message}`);
            } finally {
                site.navigationTracker?.finalize();
=======
                if (!site.skipDefaultNavigationFinalize) {
                    site.navigationTracker?.finalize();
                }
            } finally {
                releaseLock();
>>>>>>> b454b7cf685dc6f58144e59307d4787fce1e878b
            }
        }
    }
}

module.exports = {
    runClientCrawler
};