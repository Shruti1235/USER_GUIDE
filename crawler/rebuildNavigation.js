const fs = require("fs");
const path = require("path");

const { loadConfig } = require("./common/configLoader");
const { createNavigationTracker } = require("./navigationTracker");

function listJsonFiles(directory) {
    if (!fs.existsSync(directory)) return [];
    const files = [];
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
        const entryPath = path.join(directory, entry.name);
        if (entry.isDirectory()) {
            files.push(...listJsonFiles(entryPath));
        } else if (entry.isFile() && entry.name.endsWith(".json")) {
            files.push(entryPath);
        }
    }
    return files;
}

function canonicalUrl(value) {
    try {
        const url = new URL(value);
        url.hash = "";
        return url.href;
    } catch {
        return null;
    }
}

function readExistingFlow(navigationDirectory, tracker) {
    const flowPath = path.join(navigationDirectory, "navigation-flow.json");
    if (!fs.existsSync(flowPath)) return;

    try {
        const flow = JSON.parse(fs.readFileSync(flowPath, "utf8"));
        const historyPath = path.join(
            navigationDirectory,
            "crawling-history.json"
        );
        const guidePath = path.join(
            navigationDirectory,
            "navigation-guide.json"
        );
        let priorGuide;
        if (fs.existsSync(guidePath)) {
            try {
                priorGuide = JSON.parse(fs.readFileSync(guidePath, "utf8"));
            } catch {
                priorGuide = null;
            }
        }
        let history;
        if (fs.existsSync(historyPath)) {
            try {
                history = JSON.parse(
                    fs.readFileSync(historyPath, "utf8")
                );
            } catch {
                history = null;
            }
        }
        const historySource = flow.historySource ||
            (history?.source === "crawler-observations" ||
            priorGuide?.source === "crawler-observations" ||
            flow.source === "crawler-observations" ||
            (flow.source === "rebuilt-from-captured-json" &&
                flow.history?.length > 0)
                ? "crawler-observations"
                : "rebuilt-from-captured-json");
        const hasLiveTrackerData =
            flow.source === "crawler-observations" ||
            priorGuide?.source === "crawler-observations" ||
            historySource === "crawler-observations";
        tracker.historySource = historySource;
        tracker.rebuildHasLiveData = hasLiveTrackerData;
        tracker.rebuildHistory =
            historySource === "crawler-observations" &&
            history?.source !== "rebuilt-from-captured-json"
                ? history?.events || flow.history || []
                : [];
        const pagesById = new Map(
            (flow.pages || []).map(page => [page.pageId, page])
        );
        tracker.rebuildSnapshot = {
            visitedByUrl: new Map(),
            traversedByRelationshipId: new Map()
        };
        for (const pageData of flow.pages || []) {
            const page = tracker.pageForUrl(
                pageData.url,
                pageData.discoveryLabel
            );
            if (page) {
                if (pageData.title) page.title = pageData.title;
                tracker.rebuildSnapshot.visitedByUrl.set(
                    page.url,
                    Boolean(pageData.visited)
                );
            }
        }
        const relationships = [
            ...(flow.relationships || []),
            ...(flow.recordRelationships || [])
        ];
        for (const edge of relationships) {
            const fromPage = pagesById.get(edge.fromPageId);
            const toPage = pagesById.get(edge.toPageId);
            if (!toPage?.url) continue;
            if (!fromPage?.url && !hasLiveTrackerData) continue;
            const relationship = tracker.recordNavigation({
                fromUrl: fromPage?.url || null,
                toUrl: toPage.url,
                actionType: edge.actionType,
                navigationMethod: edge.navigationMethod,
                triggerText: edge.triggerText,
                elementType: edge.elementType,
                observedOnly: !edge.traversed
            });
            if (relationship) {
                tracker.rebuildSnapshot.traversedByRelationshipId.set(
                    relationship.relationshipId,
                    hasLiveTrackerData && Boolean(edge.traversed)
                );
            }
        }
    } catch (error) {
        console.warn(`Could not reuse ${flowPath}: ${error.message}`);
    }
}

function recordCapturedPage(filePath, siteRoot, tracker) {
    let pageData;
    try {
        pageData = JSON.parse(fs.readFileSync(filePath, "utf8"));
    } catch {
        return false;
    }
    if (!pageData.pageInfo?.url) return false;

    const savedNavigationEvent = pageData.navigationEvent;
    const pageUrl = pageData.interaction?.parentUrl || pageData.pageInfo.url;
    const canonicalPageUrl = canonicalUrl(pageUrl);
    if (!canonicalPageUrl) return false;

    tracker.pageForUrl(canonicalPageUrl, pageData.captureLabel);

    const screenshotPath = path.join(
        path.dirname(filePath),
        "screenshot.png"
    );
    tracker.lastVisitedPageId = null;
    tracker.recordPage(pageData, {
        jsonPath: filePath,
        screenshotPath: fs.existsSync(screenshotPath)
            ? screenshotPath
            : null
    });
    if (savedNavigationEvent) {
        tracker.rebuildCapturedHistory ||= [];
        tracker.rebuildCapturedHistory.push(savedNavigationEvent);
    }

    const parentOrigin = new URL(canonicalPageUrl).origin;
    const menuLinks = new Set(
        (pageData.navigation || []).flatMap(group => group.links || [])
            .map(link => canonicalUrl(link.href))
            .filter(Boolean)
    );
    for (const link of pageData.links || []) {
        const targetUrl = canonicalUrl(link.href);
        if (!targetUrl) continue;
        try {
            if (new URL(targetUrl).origin !== parentOrigin) continue;
        } catch {
            continue;
        }
        if (menuLinks.has(targetUrl)) continue;
        tracker.recordNavigation({
            fromUrl: canonicalPageUrl,
            toUrl: targetUrl,
            actionType: link.navigationType || "link-navigation",
            navigationMethod: link.navigationType ? "click" : "link",
            triggerText: link.text,
            elementType: link.elementType || "link",
            observedOnly: true
        });
    }
    return true;
}

function getRebuildEntryPage(siteRoot, tracker) {
    const loginFiles = listJsonFiles(path.join(siteRoot, "login")).sort();
    for (const filePath of loginFiles) {
        try {
            const pageData = JSON.parse(fs.readFileSync(filePath, "utf8"));
            const url = canonicalUrl(
                pageData.interaction?.parentUrl || pageData.pageInfo?.url
            );
            if (url) return tracker.pageForUrl(url);
        } catch {
            // Continue to the next captured login file.
        }
    }

    return [...tracker.pages.values()].find(page =>
        tracker.pageSection(page).section === "Website Landing Page" &&
        page.visited
    ) || [...tracker.pages.values()].find(page => page.visited) || null;
}

function rebuildSiteNavigation(site, outputRoot) {
    const siteRoot = path.resolve(outputRoot, site.id);
    const navigationDirectory = path.join(siteRoot, "navigation");
    const tracker = createNavigationTracker(
        site.id,
        outputRoot,
        site
    );
    if (!tracker) return;

    readExistingFlow(navigationDirectory, tracker);
    let captures = 0;
    for (const outputFolder of ["login", "pages", "forgot-password"]) {
        for (const filePath of listJsonFiles(path.join(siteRoot, outputFolder))) {
            if (recordCapturedPage(filePath, siteRoot, tracker)) captures++;
        }
    }

    if (!tracker.rebuildHasLiveData) {
        const entryPage = getRebuildEntryPage(siteRoot, tracker);
        if (entryPage) {
            tracker.recordNavigation({
                fromUrl: null,
                toUrl: entryPage.url,
                actionType: tracker.pageSection(entryPage).section ===
                    "Authentication"
                    ? "authentication"
                    : "landing-page",
                navigationMethod: "page.goto",
                observedOnly: false
            });
        }
    }

    for (const relationship of tracker.relationships) {
        if (!relationship.fromPageId) {
            relationship.traversed = true;
        } else if (tracker.rebuildSnapshot?.traversedByRelationshipId.has(
            relationship.relationshipId
        )) {
            relationship.traversed = tracker.rebuildSnapshot
                .traversedByRelationshipId
                .get(relationship.relationshipId);
        } else {
            // Existing page JSON shows that a route was available, not that a
            // user or crawler actually followed it.
            relationship.traversed = false;
        }
    }

    if (tracker.rebuildSnapshot) {
        for (const page of tracker.pages.values()) {
            if (tracker.rebuildSnapshot.visitedByUrl.get(page.url) ||
                page.captures.length > 0 || page.interactions.length > 0) {
                page.visited = true;
            } else if (page.captures.length === 0 &&
                page.interactions.length === 0) {
                page.visited = false;
            }
        }
    }

    // The rebuild adds graph edges from captured links; it does not replay
    // browser activity, so retain recorded history instead of implying that
    // files were visited in filesystem order.
    const historyByEvent = new Map();
    for (const event of [
        ...(tracker.rebuildHistory || []),
        ...(tracker.rebuildCapturedHistory || [])
    ]) {
        const key = `${event.sequence}|${event.pageId}|${event.type}`;
        const existing = historyByEvent.get(key);
        if (!existing || (!existing.capture && event.capture)) {
            historyByEvent.set(key, event);
        }
    }
    tracker.history = [...historyByEvent.values()].sort(
        (left, right) => left.sequence - right.sequence
    );
    tracker.rebuildOnly = true;

    tracker.finalize();
    console.log(`${site.name || site.id}: Navigation files rebuilt from ${captures} captures.`);
}

function rebuildAllNavigation() {
    const config = loadConfig();
    const outputRoot = config.output.folder || "output";
    for (const site of config.websites) {
        try {
            rebuildSiteNavigation(site, outputRoot);
        } catch (error) {
            console.error(`${site.id}: Navigation rebuild failed: ${error.message}`);
        }
    }
}

if (require.main === module) {
    rebuildAllNavigation();
}

module.exports = {
    rebuildAllNavigation,
    rebuildSiteNavigation
};
