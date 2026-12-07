const { runPublicCrawler } = require("./sites/public");
const { runAdminCrawler } = require("./sites/admin");
const { runClientCrawler } = require("./sites/client");

async function runCrawler(input) {
    const cliOptions = typeof input === "string"
        ? { siteName: input }
        : (input || {});

    const crawlers = {
        public: runPublicCrawler,
        client: runClientCrawler,
        admin: runAdminCrawler
    };

    const selectedSite = cliOptions.siteName === undefined || cliOptions.siteName === null
        ? null
        : String(cliOptions.siteName).trim().toLowerCase();

    if (
        selectedSite !== null &&
        !Object.prototype.hasOwnProperty.call(crawlers, selectedSite)
    ) {
        throw new Error(
            `Unknown portal "${cliOptions.siteName}". Choose public, client, or admin.`
        );
    }

    console.log("========== CRAWLER STARTED ==========");
    if (cliOptions.dryRun) {
        console.log("[DRY-RUN MODE] No pages will be crawled or written to output/.");
    }

    const portals = selectedSite
        ? [selectedSite]
        : ["public", "client", "admin"];

    const results = await Promise.allSettled(portals.map(async portal => {
        try {
            await crawlers[portal](cliOptions);
        } catch (error) {
            const message = error && error.message
                ? error.message
                : String(error);
            console.error(`${portal} portal crawl failed: ${message}`);
            throw new Error(`${portal} portal crawl failed: ${message}`);
        }
    }));

    const failures = results
        .filter(result => result.status === "rejected")
        .map(result => result.reason.message);

    if (failures.length > 0) {
        throw new Error(failures.join("\n"));
    }

    console.log("========== CRAWLER COMPLETED ==========");
}

module.exports = {
    runCrawler
};