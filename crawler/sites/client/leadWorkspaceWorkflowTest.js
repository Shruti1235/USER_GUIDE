const fs = require("fs");
const path = require("path");

const projectRoot = path.resolve(__dirname, "../../..");
require("dotenv").config({ path: path.join(projectRoot, ".env") });

const { loadConfig, resolveWebsiteConfig } = require("../../common/configLoader");
const { createBrowser } = require("../../common/browserManager");
const { runClientLeadWorkspaceWorkflow } = require("./leadWorkspaceWorkflow");
const { getClientWorkflowDirectory } = require("./workflowOutput");

const LEAD_WORKSPACE_URL = "https://asponte-stg.nlproducts.net/lead-workspace";
const EXPECTED_CAPTURES = [
    ["lead-workspace", "lead-workspace"],
    ["more", "more"],
    ["apply-filter", "apply-filter"],
    ["status", "status"]
];

async function runLeadWorkspaceWorkflowTest() {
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

        await page.goto(LEAD_WORKSPACE_URL, {
            waitUntil: config.crawler.waitUntil,
            timeout: config.crawler.timeout
        });

        const outputRoot = path.resolve(
            projectRoot,
            config.output.folder || "output"
        );
        site.clientOutputConfig = { outputRoot };
        const completed = await runClientLeadWorkspaceWorkflow({
            page,
            site,
            pageUrl: LEAD_WORKSPACE_URL
        });
        if (!completed || !site.clientLeadWorkspaceWorkflowCaptured) {
            throw new Error("The Client Lead Workspace workflow did not capture its initial state.");
        }

        const workflowRoot = getClientWorkflowDirectory(site, "lead-workspace-workflow");
        for (const [folder, file] of EXPECTED_CAPTURES) {
            const captureFolder = path.join(
                workflowRoot,
                folder
            );
            for (const artifact of [`${file}.json`, "screenshot.png"]) {
                const artifactPath = path.join(captureFolder, artifact);
                if (!fs.existsSync(artifactPath)) {
                    throw new Error(`Lead Workspace workflow test is missing ${artifactPath}`);
                }
            }
        }
        console.log("Client Lead Workspace workflow test completed; all four JSON/screenshot folders exist.");
    } finally {
        await browser.close();
    }
}

runLeadWorkspaceWorkflowTest().catch(error => {
    console.error(`Client Lead Workspace workflow test failed: ${error.message}`);
    process.exitCode = 1;
});
