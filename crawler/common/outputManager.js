const fs = require("fs");
const path = require("path");
const { isSafeFolderName } = require("../sitemap/crawlState");

function slugify(text) {
    return String(text || "untitled")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 80) || "untitled";
}

const ADMIN_REQUEST_PAGE_NAMES = new Map([
    ["/affiliate-requests", "Affiliate Requests"],
    ["/demo-requests", "Demo Requests"],
    ["/collaboration-requests", "Collaboration Requests"],
    ["/contact-request", "Contact Requests"],
    ["/user-feedback-requests", "User Feedback Requests"]
]);

const ADMIN_CAPTURE_NAMES = new Map([
    ["general-information", "General information"],
    ["point-of-contact", "Point of contact"],
    ["business-overview", "Business overview"],
    ["company-details", "Company details"]
]);

function getFriendlyPageTitle(siteId, pageData, fallbackTitle) {
    if (siteId !== "admin") {
        return fallbackTitle;
    }

    const captureName = ADMIN_CAPTURE_NAMES.get(
        String(pageData.captureLabel || "").toLowerCase()
    );
    if (captureName) {
        return captureName;
    }

    let pathname = "";
    try {
        pathname = new URL(pageData.pageInfo?.url).pathname.toLowerCase();
    } catch {
        return fallbackTitle;
    }

    if (pathname === "/accounts-home") {
        return "B2B Clients";
    }

    const captureLabel = String(pageData.captureLabel || "").toLowerCase();
    if (captureLabel === "downloads-client-results") {
        return "In Progress";
    }
    if (captureLabel === "notifications") {
        return "Notifications All";
    }

    const requestName = ADMIN_REQUEST_PAGE_NAMES.get(pathname);
    if (!requestName) {
        return fallbackTitle;
    }

    if (/-plus-form$/i.test(pageData.captureLabel || "")) {
        return `Add ${requestName.replace(/s$/, "")}`;
    }

    return requestName;
}

function createPageFolder(
    outputRoot,
    siteId,
    pageNumber,
    pageTitle,
    outputFolder,
    existingFolderName = null
) {
    const outputDirectory = path.join(outputRoot, siteId, outputFolder);
    let folderName = isSafeFolderName(existingFolderName)
        ? existingFolderName
        : null;

    if (!folderName) {
        const rawPageSlug = slugify(pageTitle);
        const pageSlug = siteId === "public"
            ? rawPageSlug.replace(/-govcon-360-public-site-liferay$/i, "")
            : rawPageSlug;
        folderName = `${String(pageNumber).padStart(3, "0")}-${pageSlug}`;
    }

    const pageFolder = path.join(
        outputDirectory,
        folderName
    );

    fs.mkdirSync(pageFolder, { recursive: true });

    return pageFolder;
}

function savePageJson(pageFolder, pageData) {
    const folderName = path.basename(pageFolder);
    const jsonPath = path.join(pageFolder, `${folderName}.json`);

    fs.writeFileSync(
        jsonPath,
        JSON.stringify(pageData, null, 2),
        "utf8"
    );

    console.log(`JSON saved: ${jsonPath}`);

    return jsonPath;
}

function getScreenshotPath(pageFolder) {
    return path.join(pageFolder, "screenshot.png");
}

function getPageJsonPath(pageFolder) {
    const folderName = path.basename(pageFolder);
    return path.join(pageFolder, `${folderName}.json`);
}

function recordPageCapture(
    navigationTracker,
    pageData,
    outputPaths,
    navigationContext
) {
    if (!navigationTracker) {
        return;
    }

    try {
        navigationTracker.recordPage(
            pageData,
            outputPaths,
            navigationContext
        );
    } catch (error) {
        const message = error && error.message
            ? error.message
            : String(error);
        console.warn(
            `Navigation metadata could not be recorded: ${message}`
        );
    }
}

function savePageOutput({
    outputRoot,
    siteId,
    pageNumber,
    pageData,
    folderName,
    existingFolderName = null,
    saveJson = true,
    outputFolder = "pages",
    screenshotsEnabled = true,
    navigationTracker,
    navigationContext
}) {
    const requestedTitle =
        pageData.captureLabel ||
        folderName ||
        pageData.pageInfo?.title ||
        `page-${pageNumber}`;
    const pageTitle = getFriendlyPageTitle(
        siteId,
        pageData,
        requestedTitle
    );

    const pageFolder = createPageFolder(
        outputRoot,
        siteId,
        pageNumber,
        pageTitle,
        outputFolder,
        existingFolderName
    );

    const outputPaths = {
        pageFolder,
        jsonPath: saveJson ? getPageJsonPath(pageFolder) : null,
        screenshotPath: getScreenshotPath(pageFolder)
    };

    recordPageCapture(
        navigationTracker,
        pageData,
        {
            ...outputPaths,
            screenshotPath: screenshotsEnabled
                ? outputPaths.screenshotPath
                : null
        },
        navigationContext
    );

    const jsonPath = saveJson
        ? savePageJson(pageFolder, pageData)
        : null;

    return {
        ...outputPaths,
        jsonPath
    };
}

module.exports = {
    recordPageCapture,
    savePageOutput
};