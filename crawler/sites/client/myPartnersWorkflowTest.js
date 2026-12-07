const fs = require("fs");
const path = require("path");

const projectRoot = path.resolve(__dirname, "../../..");
require("dotenv").config({ path: path.join(projectRoot, ".env") });

const { loadConfig, resolveWebsiteConfig } = require("../../common/configLoader");
const { createBrowser } = require("../../common/browserManager");
const { runClientMyPartnersWorkflow } = require("./myPartnersWorkflow");
const { getClientWorkflowDirectory } = require("./workflowOutput");

const MY_PARTNERS_URL = "https://asponte-stg.nlproducts.net/my-partners";
const EXPECTED_TABS = [
    ["invitations", "invitations", "Invitations"],
    ["opportunities", "opportunities", "Opportunities"],
    ["documents", "documents", "Documents"],
    ["messages", "messages", "Messages"],
    ["saved-comparisons", "saved-comparisons", "Saved Comparisons"]
];

async function runMyPartnersWorkflowTest() {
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

        await page.goto(MY_PARTNERS_URL, {
            waitUntil: config.crawler.waitUntil,
            timeout: config.crawler.timeout
        });
        const outputRoot = path.resolve(
            projectRoot,
            config.output.folder || "output"
        );
        site.clientOutputConfig = { outputRoot };
        const completed = await runClientMyPartnersWorkflow({
            page,
            site,
            pageUrl: MY_PARTNERS_URL
        });
        if (!completed || !site.clientMyPartnersWorkflowCaptured) {
            throw new Error("The Client My Partners workflow did not capture all five tabs.");
        }

        const workflowRoot = getClientWorkflowDirectory(site, "my-partners-workflow");
        for (const [folder, file, label] of EXPECTED_TABS) {
            const folderPath = path.join(workflowRoot, folder);
            const jsonPath = path.join(folderPath, file + ".json");
            const screenshotPath = path.join(folderPath, "screenshot.png");
            for (const artifactPath of [jsonPath, screenshotPath]) {
                if (!fs.existsSync(artifactPath)) {
                    throw new Error("My Partners workflow is missing " + artifactPath);
                }
                if (fs.statSync(artifactPath).mtimeMs < startedAt - 1000) {
                    throw new Error("My Partners workflow did not create a fresh " + artifactPath);
                }
            }
            const pageData = JSON.parse(fs.readFileSync(jsonPath, "utf8"));
            if (pageData.interaction?.label !== "Capture " + label + " tab") {
                throw new Error("My Partners capture does not contain the " + label + " tab state.");
            }
        }
        console.log("Client My Partners workflow test passed; all five tab folders contain fresh JSON and screenshots.");
    } finally {
        await browser.close();
    }
}

runMyPartnersWorkflowTest().catch(error => {
    console.error("Client My Partners workflow test failed: " + error.message);
    process.exitCode = 1;
});
