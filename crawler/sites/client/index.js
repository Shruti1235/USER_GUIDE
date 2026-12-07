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
    initSiteStateContext,
    runWithSitemapSupport
} = require("../../sitemap/siteSitemapRunner");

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

        await runWithSitemapSupport({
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
                if (!site.skipDefaultNavigationFinalize) {
                    site.navigationTracker?.finalize();
                }
            } finally {
                releaseLock();
            }
        }
    }
}

module.exports = {
    runClientCrawler
};