const fs = require("fs");
const path = require("path");

const projectRoot = path.resolve(__dirname, "../../..");
require("dotenv").config({ path: path.join(projectRoot, ".env") });

const { loadConfig, resolveWebsiteConfig } = require("../../common/configLoader");
const { createBrowser } = require("../../common/browserManager");
const { runClientFindNurtureWorkflow } = require("./findNurtureWorkflow");
const { getClientWorkflowDirectory } = require("./workflowOutput");

const FIND_NURTURE_URL = "https://asponte-stg.nlproducts.net/find-and-nurture";
const EXPECTED_CAPTURES = [
    ["default", "default"],
    ["clear", "clear"],
    ["saved", "saved"]
];

async function runFindNurtureWorkflowTest() {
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

        await page.goto(FIND_NURTURE_URL, {
            waitUntil: config.crawler.waitUntil,
            timeout: config.crawler.timeout
        });

        const outputRoot = path.resolve(
            projectRoot,
            config.output.folder || "output"
        );
        site.clientOutputConfig = { outputRoot };
        const completed = await runClientFindNurtureWorkflow({
            page,
            site,
            pageUrl: FIND_NURTURE_URL
        });
        if (!completed || !site.clientFindNurtureWorkflowCaptured) {
            throw new Error("The Client Find and Nurture workflow did not capture its default state.");
        }

        const workflowRoot = getClientWorkflowDirectory(site, "find-and-nurture-workflow");
        for (const [folder, file] of EXPECTED_CAPTURES) {
            const captureFolder = path.join(
                workflowRoot,
                folder
            );
            for (const artifact of [`${file}.json`, "screenshot.png"]) {
                const artifactPath = path.join(captureFolder, artifact);
                if (!fs.existsSync(artifactPath)) {
                    throw new Error(`Find and Nurture workflow test is missing ${artifactPath}`);
                }
            }
        }
        console.log("Client Find and Nurture workflow test completed; all three JSON/screenshot folders exist.");
    } finally {
        await browser.close();
    }
}

runFindNurtureWorkflowTest().catch(error => {
    console.error(`Client Find and Nurture workflow test failed: ${error.message}`);
    process.exitCode = 1;
});
