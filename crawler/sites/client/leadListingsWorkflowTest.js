const fs = require("fs");
const path = require("path");

const projectRoot = path.resolve(__dirname, "../../..");
require("dotenv").config({ path: path.join(projectRoot, ".env") });

const { loadConfig, resolveWebsiteConfig } = require("../../common/configLoader");
const { createBrowser } = require("../../common/browserManager");
const {
    getClientLeadListingPage,
    runClientLeadListingWorkflow
} = require("./leadListingsWorkflow");
const { getClientWorkflowDirectory } = require("./workflowOutput");

const TARGETS = {
    "procurement-notices": "https://asponte-stg.nlproducts.net/procurement-notices",
    "sam.gov-leads": "https://asponte-stg.nlproducts.net/sam.gov-leads",
    recompetes: "https://asponte-stg.nlproducts.net/recompetes"
};
const BASE_CAPTURES = [
    ["default", "default"],
    ["clear", "clear"]
];

async function login(page, site, config) {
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
}

async function runLeadListingWorkflowTest(targetName) {
    const normalizedTarget = String(targetName || "").trim().toLowerCase();
    const pageUrl = TARGETS[normalizedTarget];
    if (!pageUrl) {
        throw new Error(
            "Choose one target: " + Object.keys(TARGETS).join(", ") + "."
        );
    }
    const pageConfig = getClientLeadListingPage(pageUrl);
    const config = loadConfig();
    const clientConfig = config.websites.find(site => site.id === "client");
    if (!clientConfig) throw new Error("Client website configuration was not found.");

    const site = resolveWebsiteConfig(clientConfig);
    const { browser, page } = await createBrowser(
        config.browser,
        site.parsedStartUrl.origin
    );
    const startedAt = Date.now();

    try {
        await login(page, site, config);
        await page.goto(pageUrl, {
            waitUntil: config.crawler.waitUntil,
            timeout: config.crawler.timeout
        });

        const outputRoot = path.resolve(
            projectRoot,
            config.output.folder || "output"
        );
        site.clientOutputConfig = { outputRoot };
        const completed = await runClientLeadListingWorkflow({
            page,
            site,
            pageUrl
        });
        if (!completed ||
            !site.clientLeadListingWorkflowsCaptured?.has(pageConfig.key)) {
            throw new Error(
                "The Client " + pageConfig.title + " workflow did not capture its default state."
            );
        }

        const expectedCaptures = pageConfig.captureSaved
            ? BASE_CAPTURES.concat([["saved", "saved"]])
            : BASE_CAPTURES;
        const workflowRoot = getClientWorkflowDirectory(site, pageConfig.workflow);
        for (const [folder, file] of expectedCaptures) {
            const captureFolder = path.join(workflowRoot, folder);
            for (const artifact of [file + ".json", "screenshot.png"]) {
                const artifactPath = path.join(captureFolder, artifact);
                if (!fs.existsSync(artifactPath)) {
                    throw new Error(pageConfig.title + " workflow is missing " + artifactPath);
                }
                if (fs.statSync(artifactPath).mtimeMs < startedAt - 1000) {
                    throw new Error(
                        pageConfig.title + " workflow did not create a fresh " + artifactPath
                    );
                }
            }
        }
        console.log(
            "Client " + pageConfig.title +
            " workflow test passed; all expected fresh JSON/screenshot folders exist."
        );
    } finally {
        await browser.close();
    }
}

runLeadListingWorkflowTest(process.argv[2]).catch(error => {
    console.error("Client lead listing workflow test failed: " + error.message);
    process.exitCode = 1;
});
