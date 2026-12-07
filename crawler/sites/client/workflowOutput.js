const fs = require("fs");
const path = require("path");

function slug(value, fallback) {
    return String(value || fallback || "state")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "")
        .slice(0, 70) || fallback || "state";
}

function captureInfo(folderPath) {
    const jsonFile = fs.readdirSync(folderPath)
        .find(name => name.toLowerCase().endsWith(".json"));
    if (!jsonFile) return null;
    try {
        const data = JSON.parse(fs.readFileSync(path.join(folderPath, jsonFile), "utf8"));
        if (!data.pageInfo?.url) return null;
        return { data, url: new URL(data.pageInfo.url).href };
    } catch {
        return null;
    }
}

function workflowName(url) {
    const parsed = new URL(url);
    const endpoint = slug(parsed.pathname.split("/").filter(Boolean).join("-") || "home");
    const query = parsed.search
        ? "-query-" + slug(parsed.search, "parameters")
        : "";
    return endpoint + query + "-workflow";
}

function stateName(capture, endpoint, index) {
    if (!capture.data.interaction) {
        return index === 1 ? endpoint : endpoint + "-page-" + index;
    }
    const interaction = capture.data.interaction;
    const label = interaction.label || interaction.type || "state-" + index;
    return slug((interaction.type || "click") + "-" + label, "state-" + index);
}

function normalizeWorkflowStateName(name) {
    return String(name || "state").replace(/^\d+-/, "");
}

function replaceTrackerPaths(tracker, replacements) {
    if (!tracker) return;
    const visited = new Set();
    const visit = value => {
        if (!value || typeof value !== "object" || visited.has(value)) return;
        visited.add(value);
        if (value instanceof Map) {
            for (const [key, entry] of value) {
                visit(key);
                visit(entry);
            }
            return;
        }
        if (value instanceof Set) {
            for (const entry of value) visit(entry);
            return;
        }
        for (const key of Object.keys(value)) {
            const entry = value[key];
            if (typeof entry === "string") {
                let updated = entry;
                for (const [from, to] of replacements) {
                    if (updated === from || updated.startsWith(from + "/")) {
                        updated = to + updated.slice(from.length);
                        break;
                    }
                }
                value[key] = updated;
            } else {
                visit(entry);
            }
        }
    };
    visit(tracker);
}

function folderHasFreshFile(folderPath, runStartedAt) {
    if (!fs.existsSync(folderPath)) return false;
    const pending = [folderPath];
    while (pending.length) {
        const current = pending.pop();
        for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
            const entryPath = path.join(current, entry.name);
            if (entry.isDirectory()) {
                pending.push(entryPath);
            } else if (entry.isFile() &&
                fs.statSync(entryPath).mtimeMs >= runStartedAt - 1000) {
                return true;
            }
        }
    }
    return false;
}

function highestFreshPageNumber(pagesRoot, runStartedAt) {
    if (!fs.existsSync(pagesRoot)) return 0;
    return fs.readdirSync(pagesRoot, { withFileTypes: true })
        .reduce((highest, entry) => {
            const match = entry.isDirectory() && entry.name.match(/^(\d+)-/);
            if (!match || !folderHasFreshFile(path.join(pagesRoot, entry.name), runStartedAt)) {
                return highest;
            }
            return Math.max(highest, Number(match[1]));
        }, 0);
}

function mergeWorkflowFolder(source, destination) {
    fs.mkdirSync(destination, { recursive: true });
    for (const entry of fs.readdirSync(source, { withFileTypes: true })) {
        const sourcePath = path.join(source, entry.name);
        const normalizedName = normalizeWorkflowStateName(entry.name);
        const destinationPath = path.join(destination, normalizedName);
        if (entry.isDirectory()) {
            if (fs.existsSync(destinationPath)) {
                fs.rmSync(destinationPath, { recursive: true, force: true });
            }
            fs.renameSync(sourcePath, destinationPath);
        } else {
            fs.copyFileSync(sourcePath, destinationPath);
            fs.unlinkSync(sourcePath);
        }
    }
    if (fs.existsSync(source) && fs.readdirSync(source).length === 0) {
        fs.rmdirSync(source);
    }
}

function getClientWorkflowDirectory(site, workflow) {
    const outputRoot = site?.clientOutputConfig?.outputRoot;
    if (!outputRoot) throw new Error("Client workflow output path is missing.");
    const pagesRoot = path.join(outputRoot, "client", "pages");
    fs.mkdirSync(pagesRoot, { recursive: true });

    const workflowNameValue = slug(workflow, "workflow");
    site.clientWorkflowDirectories ||= new Map();
    if (site.clientWorkflowDirectories.has(workflowNameValue)) {
        return site.clientWorkflowDirectories.get(workflowNameValue);
    }

    site.clientWorkflowRunStartedAt ||= Date.now();
    const highest = Math.max(
        Number(site.clientWorkflowOutputHighWater || 0),
        highestFreshPageNumber(pagesRoot, site.clientWorkflowRunStartedAt)
    );
    const pageNumber = highest + 1;
    const numberedName = String(pageNumber).padStart(3, "0") + "-" + workflowNameValue;
    const destination = path.join(pagesRoot, numberedName);
    const legacy = path.join(pagesRoot, workflowNameValue);

    if (fs.existsSync(legacy)) {
        if (fs.existsSync(destination)) {
            mergeWorkflowFolder(legacy, destination);
        } else {
            fs.renameSync(legacy, destination);
            for (const child of fs.readdirSync(destination, { withFileTypes: true })) {
                if (!child.isDirectory()) continue;
                const normalized = normalizeWorkflowStateName(child.name);
                if (normalized === child.name) continue;
                const sourcePath = path.join(destination, child.name);
                const targetPath = path.join(destination, normalized);
                if (fs.existsSync(targetPath)) {
                    fs.rmSync(sourcePath, { recursive: true, force: true });
                } else {
                    fs.renameSync(sourcePath, targetPath);
                }
            }
        }
    } else if (fs.existsSync(destination) &&
        !folderHasFreshFile(destination, site.clientWorkflowRunStartedAt)) {
        fs.rmSync(destination, { recursive: true, force: true });
    }

    fs.mkdirSync(destination, { recursive: true });
    site.clientWorkflowOutputHighWater = pageNumber;
    site.clientWorkflowDirectories.set(workflowNameValue, destination);
    return destination;
}

function getClientWorkflowStateDirectory(site, workflow, stateFolder) {
    return path.join(
        getClientWorkflowDirectory(site, workflow),
        normalizeWorkflowStateName(stateFolder)
    );
}

function normalizeNumberedWorkflowFolders(pagesRoot, isReady) {
    const replacements = [];
    for (const entry of fs.readdirSync(pagesRoot, { withFileTypes: true })) {
        if (!entry.isDirectory() || !/^\d+-.+-workflow$/i.test(entry.name)) continue;
        const workflowPath = path.join(pagesRoot, entry.name);
        for (const state of fs.readdirSync(workflowPath, { withFileTypes: true })) {
            if (!state.isDirectory() || !isReady(path.join(workflowPath, state.name))) continue;
            const normalized = normalizeWorkflowStateName(state.name);
            if (normalized === state.name) continue;
            const sourcePath = path.join(workflowPath, state.name);
            const destinationPath = path.join(workflowPath, normalized);
            if (fs.existsSync(destinationPath)) {
                fs.rmSync(sourcePath, { recursive: true, force: true });
            } else {
                fs.renameSync(sourcePath, destinationPath);
            }
            replacements.push([
                "pages/" + entry.name + "/" + state.name,
                "pages/" + entry.name + "/" + normalized
            ]);
        }
    }
    return replacements;
}

function organizeClientWorkflowOutput({
    outputRoot,
    navigationTracker,
    site,
    isReady = () => true
}) {
    const pagesRoot = path.join(outputRoot, "client", "pages");
    if (!fs.existsSync(pagesRoot)) return;

    const pathReplacements = normalizeNumberedWorkflowFolders(pagesRoot, isReady);
    const capturesByUrl = new Map();
    for (const entry of fs.readdirSync(pagesRoot, { withFileTypes: true })) {
        if (!entry.isDirectory() || !/^\d+-/.test(entry.name) ||
            /-workflow$/i.test(entry.name)) continue;
        const sourcePath = path.join(pagesRoot, entry.name);
        if (!isReady(sourcePath)) continue;
        const capture = captureInfo(sourcePath);
        if (!capture) continue;
        const captures = capturesByUrl.get(capture.url) || [];
        captures.push({ ...capture, sourcePath, sourceName: entry.name });
        capturesByUrl.set(capture.url, captures);
    }

    for (const [url, captures] of capturesByUrl) {
        if (!captures.some(capture => capture.data.interaction)) continue;
        captures.sort((left, right) =>
            Number(left.sourceName.match(/^\d+/)?.[0] || 0) -
            Number(right.sourceName.match(/^\d+/)?.[0] || 0)
        );
        const name = workflowName(url);
        const firstPageNumber = Number(captures[0].sourceName.match(/^\d+/)?.[0] || 0);
        const workflowFolder = String(firstPageNumber).padStart(3, "0") + "-" + name;
        const workflowPath = path.join(pagesRoot, workflowFolder);
        fs.mkdirSync(workflowPath, { recursive: true });
        const endpoint = slug(new URL(url).pathname.split("/").filter(Boolean).join("-") || "home");
        let initialIndex = 0;

        for (const [offset, capture] of captures.entries()) {
            if (!capture.data.interaction) initialIndex++;
            const fallbackIndex = capture.data.interaction ? offset + 1 : initialIndex;
            let destinationName = stateName(capture, endpoint, fallbackIndex);
            let uniqueIndex = 2;
            while (fs.existsSync(path.join(workflowPath, destinationName))) {
                destinationName = stateName(capture, endpoint, fallbackIndex) + "-" + uniqueIndex++;
            }
            const destinationPath = path.join(workflowPath, destinationName);
            fs.renameSync(capture.sourcePath, destinationPath);
            pathReplacements.push([
                "pages/" + capture.sourceName,
                "pages/" + workflowFolder + "/" + destinationName
            ]);
        }

        const consumedPageNumber = Math.max(...captures.map(capture =>
            Number(capture.sourceName.match(/^\d+/)?.[0] || 0)
        ));
        if (site) {
            site.clientWorkflowOutputHighWater = Math.max(
                Number(site.clientWorkflowOutputHighWater || 0),
                consumedPageNumber
            );
        }
    }

    replaceTrackerPaths(navigationTracker, pathReplacements);
}

function collectFileSignature(folderPath) {
    const files = [];
    const pending = [folderPath];
    while (pending.length) {
        const current = pending.pop();
        for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
            const entryPath = path.join(current, entry.name);
            if (entry.isDirectory()) {
                pending.push(entryPath);
            } else if (entry.isFile()) {
                const stat = fs.statSync(entryPath);
                files.push(path.relative(folderPath, entryPath) + ":" + stat.size + ":" + stat.mtimeMs);
            }
        }
    }
    files.sort();
    return files.join("|");
}

function startClientWorkflowOutputOrganizer({
    outputRoot,
    navigationTracker,
    site,
    screenshotsEnabled = true,
    stableMs = 2000,
    pollMs = 1000
}) {
    const pagesRoot = path.join(outputRoot, "client", "pages");
    fs.mkdirSync(pagesRoot, { recursive: true });
    const observed = new Map();

    const isReady = folderPath => {
        if (!fs.existsSync(folderPath)) return false;
        if (screenshotsEnabled && !fs.existsSync(path.join(folderPath, "screenshot.png"))) {
            return false;
        }
        const signature = collectFileSignature(folderPath);
        if (!signature) return false;
        const now = Date.now();
        const previous = observed.get(folderPath);
        if (!previous || previous.signature !== signature) {
            observed.set(folderPath, { signature, since: now });
            return false;
        }
        return now - previous.since >= stableMs;
    };

    const timer = setInterval(() => {
        try {
            organizeClientWorkflowOutput({
                outputRoot,
                navigationTracker,
                site,
                isReady
            });
        } catch (error) {
            console.warn("Client workflow output organization failed: " + error.message);
        }
    }, pollMs);
    timer.unref?.();

    return () => clearInterval(timer);
}

module.exports = {
    getClientWorkflowDirectory,
    getClientWorkflowStateDirectory,
    normalizeWorkflowStateName,
    organizeClientWorkflowOutput,
    startClientWorkflowOutputOrganizer
};
