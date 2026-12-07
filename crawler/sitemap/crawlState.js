const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

function isSafeFolderName(folderName) {
    if (typeof folderName !== "string") return false;
    const trimmed = folderName.trim();
    if (!trimmed || trimmed === "." || trimmed === ".." || trimmed === "__workflow__") {
        return false;
    }
    return /^[a-zA-Z0-9._-]+$/.test(trimmed);
}

function getStateFilePath(stateDir, outputFolder, siteId) {
    return path.resolve(process.cwd(), stateDir, outputFolder, siteId, "crawl-state.json");
}

function getLockFilePath(stateDir, outputFolder, siteId) {
    return path.resolve(process.cwd(), stateDir, outputFolder, siteId, "crawl.lock");
}

function isProcessRunning(pid) {
    if (!Number.isInteger(pid) || pid <= 0) return false;
    try {
        process.kill(pid, 0);
        return true;
    } catch {
        return false;
    }
}

function acquireSiteLock(stateDir, outputFolder, siteId) {
    const lockPath = getLockFilePath(stateDir, outputFolder, siteId);
    fs.mkdirSync(path.dirname(lockPath), { recursive: true });

    if (fs.existsSync(lockPath)) {
        try {
            const existing = JSON.parse(fs.readFileSync(lockPath, "utf8"));
            if (isProcessRunning(existing.pid)) {
                throw new Error(
                    `Another crawler process (PID ${existing.pid}) is already running for site "${siteId}" (${outputFolder}).`
                );
            }
        } catch (err) {
            if (err.message.includes("already running")) throw err;
        }
        try {
            fs.unlinkSync(lockPath);
        } catch {
            // Ignore stale lock removal race
        }
    }

    fs.writeFileSync(
        lockPath,
        JSON.stringify({ pid: process.pid, siteId, startedAt: new Date().toISOString() }, null, 2),
        "utf8"
    );

    const release = () => {
        try {
            if (fs.existsSync(lockPath)) {
                const current = JSON.parse(fs.readFileSync(lockPath, "utf8"));
                if (current.pid === process.pid) {
                    fs.unlinkSync(lockPath);
                }
            }
        } catch {
            // Ignore cleanup errors on exit
        }
    };

    process.once("exit", release);
    return release;
}

function scanExistingMaxPageNumber(outputRoot, siteId) {
    const pagesDir = path.join(outputRoot, siteId, "pages");
    if (!fs.existsSync(pagesDir)) return 0;

    let maxNum = 0;
    for (const entry of fs.readdirSync(pagesDir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const match = entry.name.match(/^(\d+)-/);
        if (match) {
            const num = Number.parseInt(match[1], 10);
            if (Number.isFinite(num) && num > maxNum) {
                maxNum = num;
            }
        }
    }
    return maxNum;
}

function hashFileOrDirectory(targetPath) {
    if (!fs.existsSync(targetPath)) return "";
    const stat = fs.statSync(targetPath);
    const hash = crypto.createHash("sha256");

    if (stat.isFile()) {
        hash.update(fs.readFileSync(targetPath));
        return hash.digest("hex");
    }

    const walk = (dir) => {
        const entries = fs.readdirSync(dir, { withFileTypes: true })
            .sort((a, b) => a.name.localeCompare(b.name));
        for (const entry of entries) {
            const full = path.join(dir, entry.name);
            const rel = path.relative(targetPath, full).replace(/\\/g, "/");
            if (entry.isDirectory()) {
                walk(full);
            } else if (entry.isFile()) {
                hash.update(rel);
                hash.update(fs.readFileSync(full));
            }
        }
    };

    walk(targetPath);
    return hash.digest("hex");
}

function getSiteCodeHash(siteId) {
    const siteDir = path.resolve(process.cwd(), "crawler", "sites", siteId);
    return hashFileOrDirectory(siteDir);
}

function getManualForgotPasswordHash(siteId) {
    const manualDir = path.resolve(process.cwd(), "manual-input", siteId, "forgot-password");
    return hashFileOrDirectory(manualDir);
}

function createEmptyState(siteId, outputRoot) {
    const maxExisting = scanExistingMaxPageNumber(outputRoot, siteId);
    return {
        version: 1,
        siteId,
        lastFullCrawlAt: null,
        nextPageNumber: maxExisting + 1,
        urls: {},
        forgotPassword: {
            status: "never_run",
            emailSubmittedAt: null,
            completedAt: null,
            manualImagesHash: null
        }
    };
}

function loadCrawlState(stateDir, outputFolder, siteId, outputRoot) {
    const filePath = getStateFilePath(stateDir, outputFolder, siteId);
    if (!fs.existsSync(filePath)) {
        return createEmptyState(siteId, outputRoot);
    }

    try {
        const parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
        const maxExisting = scanExistingMaxPageNumber(outputRoot, siteId);
        return {
            version: 1,
            siteId,
            lastFullCrawlAt: parsed.lastFullCrawlAt || null,
            nextPageNumber: Math.max(parsed.nextPageNumber || 1, maxExisting + 1),
            urls: parsed.urls && typeof parsed.urls === "object" ? parsed.urls : {},
            forgotPassword: {
                status: parsed.forgotPassword?.status || "never_run",
                emailSubmittedAt: parsed.forgotPassword?.emailSubmittedAt || null,
                completedAt: parsed.forgotPassword?.completedAt || null,
                manualImagesHash: parsed.forgotPassword?.manualImagesHash || null
            }
        };
    } catch {
        return createEmptyState(siteId, outputRoot);
    }
}

function saveCrawlState(stateDir, outputFolder, siteId, state) {
    const filePath = getStateFilePath(stateDir, outputFolder, siteId);
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const tempPath = `${filePath}.tmp`;
    fs.writeFileSync(tempPath, JSON.stringify(state, null, 2), "utf8");
    fs.renameSync(tempPath, filePath);
}

/**
 * Decides whether the forgot-password workflow may run. The workflow asks the site to send
 * a real reset email, so it must not repeat on every crawl.
 *   - --forgot always runs it.
 *   - Already captured and the manual images are unchanged: skip.
 *   - Email requested recently but the workflow never finished: skip during the cooldown.
 *   - Never run here, but output/<site>/forgot-password already holds a completed capture
 *     (older crawls): adopt it instead of sending another email.
 */
function decideForgotPassword(site, outputRoot, cooldownMinutes = 60, nowMs = Date.now()) {
    const cli = site.cliOptions || {};
    const state = site.crawlState;
    if (!state) return { run: true, reason: "no crawl state available" };
    if (cli.forceForgot) return { run: true, reason: "--forgot was passed" };

    const fp = state.forgotPassword || (state.forgotPassword = {
        status: "never_run",
        emailSubmittedAt: null,
        completedAt: null,
        manualImagesHash: null
    });
    const currentHash = getManualForgotPasswordHash(site.id);
    const cooldownMs = Math.max(0, Number(cooldownMinutes) || 0) * 60 * 1000;

    if (fp.status === "ok") {
        if (fp.manualImagesHash === currentHash) {
            return { run: false, reason: "already captured and manual images are unchanged" };
        }
        return { run: true, reason: "manual images changed since the last capture" };
    }

    if (fp.status === "submitted") {
        const since = Date.parse(fp.emailSubmittedAt || "");
        if (Number.isFinite(since) && nowMs - since < cooldownMs) {
            const minutes = Math.round((nowMs - since) / 60000);
            return {
                run: false,
                reason: `a reset email was requested ${minutes} min ago (cooldown ${cooldownMinutes} min)`
            };
        }
        return { run: true, reason: "the previous attempt did not finish" };
    }

    const flowFile = path.join(outputRoot, site.id, "forgot-password", "forgot-password-flow.json");
    if (fs.existsSync(flowFile)) {
        try {
            const flow = JSON.parse(fs.readFileSync(flowFile, "utf8"));
            if (flow.status === "completed") {
                fp.status = "ok";
                fp.completedAt = fp.completedAt || new Date().toISOString();
                fp.manualImagesHash = currentHash;
                site.persistCrawlState?.();
                return { run: false, reason: "an earlier capture already exists in output (adopted)" };
            }
        } catch {
            // Unreadable flow file: fall through and run the workflow.
        }
    }
    return { run: true, reason: "first run for this site" };
}

module.exports = {
    decideForgotPassword,
    isSafeFolderName,
    acquireSiteLock,
    loadCrawlState,
    saveCrawlState,
    scanExistingMaxPageNumber,
    getSiteCodeHash,
    getManualForgotPasswordHash
};