const fs = require("fs");
const path = require("path");

const projectRoot = path.resolve(__dirname, "../../..");
require("dotenv").config({ path: path.join(projectRoot, ".env") });

const { loadConfig, resolveWebsiteConfig } = require("../../common/configLoader");
const { createBrowser } = require("../../common/browserManager");
const { runClientPartnerFinderWorkflow } = require("./partnerFinderWorkflow");
const { getClientWorkflowDirectory } = require("./workflowOutput");

const PARTNER_FINDER_URL = "https://asponte-stg.nlproducts.net/partner-finder";
const EXPECTED_CAPTURES = [
    ["default", "partner-finder"],
    ["plus", "plus"],
    ["shortlisted", "shortlisted"]
];

async function runPartnerFinderWorkflowTest() {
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

        await page.goto(PARTNER_FINDER_URL, {
            waitUntil: config.crawler.waitUntil,
            timeout: config.crawler.timeout
        });
        const outputRoot = path.resolve(
            projectRoot,
            config.output.folder || "output"
        );
        site.clientOutputConfig = { outputRoot };

        const completed = await runClientPartnerFinderWorkflow({
            page,
            site,
            pageUrl: PARTNER_FINDER_URL
        });
        if (!completed || !site.clientPartnerFinderWorkflowCaptured) {
            throw new Error("The Client Partner Finder workflow did not capture its default state.");
        }

        const workflowRoot = getClientWorkflowDirectory(site, "partner-finder-workflow");
        for (const [folder, file] of EXPECTED_CAPTURES) {
            const captureFolder = path.join(
                workflowRoot, folder
            );
            for (const artifact of [file + ".json", "screenshot.png"]) {
                const artifactPath = path.join(captureFolder, artifact);
                if (!fs.existsSync(artifactPath)) {
                    throw new Error("Partner Finder workflow is missing " + artifactPath);
                }
                if (fs.statSync(artifactPath).mtimeMs < startedAt - 1000) {
                    throw new Error("Partner Finder workflow did not create a fresh " + artifactPath);
                }
                if (artifact.endsWith(".json")) {
                    const pageData = JSON.parse(fs.readFileSync(artifactPath, "utf8"));
                    if (file === "plus" &&
                        !/Authentication with CAC\/PIV/i.test(pageData.pageText || "")) {
                        throw new Error("Partner Finder plus capture does not show the expanded first filter.");
                    }
                    if (file === "shortlisted" &&
                        !pageData.headings?.some(heading => heading.text === "Shortlisted")) {
                        throw new Error("Partner Finder final capture is not the Shortlisted page.");
                    }
                }
            }
        }
        console.log("Client Partner Finder workflow test passed; all three fresh JSON/screenshot folders exist.");
    } finally {
        await browser.close();
    }
}

runPartnerFinderWorkflowTest().catch(error => {
    console.error("Client Partner Finder workflow test failed: " + error.message);
    process.exitCode = 1;
});
