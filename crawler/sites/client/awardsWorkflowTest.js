const fs = require("fs");
const path = require("path");

const projectRoot = path.resolve(__dirname, "../../..");
require("dotenv").config({ path: path.join(projectRoot, ".env") });

const {
    loadConfig,
    resolveWebsiteConfig
} = require("../../common/configLoader");
const { createBrowser } = require("../../common/browserManager");
const { runClientAwardsWorkflow } = require("./awardsWorkflow");
const { getClientWorkflowDirectory } = require("./workflowOutput");

const AWARDS_URL = "https://asponte-stg.nlproducts.net/data/awards";
const EXPECTED_CAPTURES = [
    ["award", "award"],
    ["export", "export"],
    ["keyword", "keyword"],
    ["save-filter", "save-filter"],
    ["filter", "filter"],
    ["add-clause", "add-clause"]
];

async function runAwardsWorkflowTest() {
    const config = loadConfig();
    const clientConfig = config.websites.find(site => site.id === "client");
    if (!clientConfig) throw new Error("Client website configuration was not found.");

    const site = resolveWebsiteConfig(clientConfig);
    const { browser, page } = await createBrowser(
        config.browser,
        site.parsedStartUrl.origin
    );

    try {
        const auth = site.auth;
        await page.goto(site.loginUrl, {
            waitUntil: config.crawler.waitUntil,
            timeout: config.crawler.timeout
        });
        const loginPageUrl = page.url();
        await page.locator(auth.usernameSelector).fill(auth.username);
        await page.locator(auth.passwordSelector).fill(auth.password);
        await Promise.all([
            Promise.any([
                page.waitForURL(url => url.href !== loginPageUrl, {
                    timeout: config.crawler.timeout
                }),
                page.locator(auth.usernameSelector).waitFor({
                    state: "hidden",
                    timeout: config.crawler.timeout
                })
            ]),
            page.locator(auth.submitSelector).click()
        ]);

        await page.goto(AWARDS_URL, {
            waitUntil: config.crawler.waitUntil,
            timeout: config.crawler.timeout
        });
        await page.locator("#awardsList-Keyword-tab").waitFor({
            state: "visible",
            timeout: config.crawler.timeout
        });

        const outputRoot = path.resolve(
            projectRoot,
            config.output.folder || "output"
        );
        site.clientOutputConfig = { outputRoot };
        const completed = await runClientAwardsWorkflow({
            page,
            site,
            pageUrl: AWARDS_URL
        });
        if (!completed || !site.clientAwardsWorkflowCaptured) {
            throw new Error("The Client Awards workflow did not capture its initial state.");
        }

        const workflowRoot = getClientWorkflowDirectory(site, "awards-workflow");
        for (const [folder, file] of EXPECTED_CAPTURES) {
            const captureFolder = path.join(
                workflowRoot,
                folder
            );
            for (const artifact of [`${file}.json`, "screenshot.png"]) {
                const artifactPath = path.join(captureFolder, artifact);
                if (!fs.existsSync(artifactPath)) {
                    throw new Error(`Awards workflow test is missing ${artifactPath}`);
                }
            }
        }
        console.log("Client Awards workflow test completed; all six JSON/screenshot folders exist.");
    } finally {
        await browser.close();
    }
}

runAwardsWorkflowTest().catch(error => {
    console.error(`Client Awards workflow test failed: ${error.message}`);
    process.exitCode = 1;
});
