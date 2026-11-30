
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
    let uniquePageNumber = pageNumber;
    const usedNumbers = new Set();

    if (fs.existsSync(outputDirectory)) {
        for (const entry of fs.readdirSync(outputDirectory, {
            withFileTypes: true
        })) {
            if (!entry.isDirectory()) {
                continue;
            }
            const match = /^(\d+)-/.exec(entry.name);
            if (match) {
                usedNumbers.add(Number(match[1]));
            }
        }
    }

    if (usedNumbers.size > 0) {
        uniquePageNumber = Math.max(
            uniquePageNumber,
            Math.max(...usedNumbers) + 1
        );
    }

    const folderName = `${String(uniquePageNumber).padStart(3, "0")}-${pageSlug}`;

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

function savePageOutput({
    outputRoot,
    siteId,
    pageNumber,
    pageData,
    folderName,
    saveJson = true,
    outputFolder = "pages"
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

    const jsonPath = saveJson
        ? savePageJson(pageFolder, pageData)
        : null;

    return {
        pageFolder,
        jsonPath,
        screenshotPath: getScreenshotPath(pageFolder)
    };
}

module.exports = {
    savePageOutput
};
