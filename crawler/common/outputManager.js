
const fs = require("fs");
const path = require("path");

function slugify(text) {
    return String(text || "untitled")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 80) || "untitled";
}

function createPageFolder(
    outputRoot,
    siteId,
    pageNumber,
    pageTitle,
    outputFolder
) {
    const pageSlug = slugify(pageTitle);
    const outputDirectory = path.join(outputRoot, siteId, outputFolder);
    const folderName = `${String(pageNumber).padStart(3, "0")}-${pageSlug}`;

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

function savePageOutput({
    outputRoot,
    siteId,
    pageNumber,
    pageData,
    folderName,
    saveJson = true,
    outputFolder = "pages",
    screenshotsEnabled = true,
    navigationTracker,
    navigationContext
}) {
    const pageTitle =
        pageData.captureLabel ||
        folderName ||
        pageData.pageInfo?.title ||
        `page-${pageNumber}`;

    const pageFolder = createPageFolder(
        outputRoot,
        siteId,
        pageNumber,
        pageTitle,
        outputFolder
    );

    const outputPaths = {
        pageFolder,
        jsonPath: saveJson ? getPageJsonPath(pageFolder) : null,
        screenshotPath: getScreenshotPath(pageFolder)
    };

    if (navigationTracker) {
        try {
            navigationTracker.recordPage(
                pageData,
                {
                    ...outputPaths,
                    screenshotPath: screenshotsEnabled
                        ? outputPaths.screenshotPath
                        : null
                },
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

    const jsonPath = saveJson
        ? savePageJson(pageFolder, pageData)
        : null;

    return {
        ...outputPaths,
        jsonPath
    };
}

module.exports = {
    savePageOutput
};
