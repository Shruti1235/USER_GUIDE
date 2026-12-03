
const path = require("path");
const {
    loadConfig,
    resolveWebsiteConfig
} = require("../../common/configLoader");

const { createBrowser } = require("../../common/browserManager");
const { crawlWebsite } = require("../../common/crawlerEngine");
const { createNavigationTracker } = require("../../navigationTracker");
const { publicCrawlHooks } = require("./crawlHooks");

async function runPublicCrawler() {
    const config = loadConfig();

    const publicSite = config.websites.find(
        site => site.id === "public"
    );

    if (!publicSite) {
        throw new Error("Public website configuration not found.");
    }

    const site = resolveWebsiteConfig(publicSite);
    site.publicOutputConfig = {
        outputRoot: path.resolve(
            process.cwd(),
            config.output.folder || "output"
        ),
        saveScreenshots: config.output.saveScreenshots !== false
    };
    site.navigationTracker = createNavigationTracker(
        site.id,
        config.output.folder,
        site
    );

    let browser;

    try {
        console.log("\n========== PUBLIC CRAWLER ==========");

        const browserData = await createBrowser(
            {
                ...config.browser,
                width: 1900,
                height: 930
            },
            site.parsedStartUrl.origin
        );

        browser = browserData.browser;

        await crawlWebsite({
            page: browserData.page,
            site,
            crawlerConfig: config.crawler,
            outputConfig: config.output,
            siteHooks: publicCrawlHooks
        });

    } finally {
        try {
            if (browser) {
                await browser.close();
                console.log("Public browser closed.");
            }
        } finally {
            site.navigationTracker?.finalize();
        }
    }
}

module.exports = {
    runPublicCrawler
};
