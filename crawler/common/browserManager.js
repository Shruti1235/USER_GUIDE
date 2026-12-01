
const { chromium } = require("playwright");

async function createBrowser(browserConfig, permissionOrigin) {
    const browser = await chromium.launch({
        headless: browserConfig.headless ?? true
    });

    let context;
    try {
        context = await browser.newContext({
            viewport: {
                width: browserConfig.width || 1440,
                height: browserConfig.height || 900
            }
        });

        await context.grantPermissions(
            ["local-network-access"],
            { origin: permissionOrigin }
        );

        const page = await context.newPage();

        return {
            browser,
            context,
            page
        };
    } catch (error) {
        const cleanupErrors = [];
        if (context) {
            try {
                await context.close();
            } catch (cleanupError) {
                cleanupErrors.push(cleanupError);
            }
        }
        try {
            await browser.close();
        } catch (cleanupError) {
            cleanupErrors.push(cleanupError);
        }
        if (cleanupErrors.length > 0) {
            const cleanupMessage = cleanupErrors
                .map(cleanupError => cleanupError.message)
                .join("; ");
            throw new Error(
                `${error.message}; browser cleanup failed: ${cleanupMessage}`
            );
        }
        throw error;
    }
}

module.exports = {
    createBrowser
};
