
const {
    loadConfig,
    resolveWebsiteConfig
} = require("../../common/configLoader");

const { createBrowser } = require("../../common/browserManager");
const { loginClient } = require("./login");
const { crawlWebsite } = require("../../common/crawlerEngine");
const { createNavigationTracker } = require("../../navigationTracker");
const { clientCrawlHooks } = require("./crawlHooks");

async function runClientCrawler() {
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

    let browser;

    try {
        console.log("\n========== CLIENT CRAWLER ==========");

        const browserData = await createBrowser(
            config.browser,
            site.parsedStartUrl.origin
        );

        browser = browserData.browser;

        // Step 1: Capture Client login page and log in
        await loginClient(
            browserData.page,
            site,
            config.crawler,
            config.output
        );

        // Step 2: Crawl from the detected post-login URL
        await crawlWebsite({
            page: browserData.page,
            site,
            crawlerConfig: config.crawler,
            outputConfig: config.output,
            siteHooks: clientCrawlHooks
        });

    } finally {
        try {
            if (browser) {
                await browser.close();
                console.log("Client browser closed.");
            }
        } finally {
            site.navigationTracker?.finalize();
        }
    }
}

module.exports = {
    runClientCrawler
};
