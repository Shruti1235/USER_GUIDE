const fs = require("fs");
const path = require("path");

function formatTimestampFolder(date = new Date()) {
    return date.toISOString().replace(/[:.]/g, "-");
}

function getLatestSnapshotDir(siteSnapshotsDir) {
    if (!fs.existsSync(siteSnapshotsDir)) return null;
    const dirs = fs.readdirSync(siteSnapshotsDir, { withFileTypes: true })
        .filter(entry => entry.isDirectory() && fs.existsSync(path.join(siteSnapshotsDir, entry.name, "urls.json")))
        .map(entry => entry.name)
        .sort();
    return dirs.length > 0 ? path.join(siteSnapshotsDir, dirs[dirs.length - 1]) : null;
}

function pruneOldSnapshots(siteSnapshotsDir, maxKeep = 2) {
    if (!fs.existsSync(siteSnapshotsDir)) return;
    const dirs = fs.readdirSync(siteSnapshotsDir, { withFileTypes: true })
        .filter(entry => entry.isDirectory())
        .map(entry => entry.name)
        .sort();

    while (dirs.length > maxKeep) {
        const oldest = dirs.shift();
        fs.rmSync(path.join(siteSnapshotsDir, oldest), {
            recursive: true,
            force: true
        });
    }
}

function computeSitemapDiff(previousEntries, currentEntries) {
    const prevMap = new Map((previousEntries || []).map(item => [item.url, item]));
    const currMap = new Map((currentEntries || []).map(item => [item.url, item]));

    const added = [];
    const modified = [];
    const removed = [];
    const unchanged = [];

    for (const [url, curr] of currMap.entries()) {
        const prev = prevMap.get(url);
        if (!prev) {
            added.push({ url, lastmod: curr.lastmod || null });
        } else if (curr.lastmod && prev.lastmod !== curr.lastmod) {
            modified.push({
                url,
                previousLastmod: prev.lastmod || null,
                lastmod: curr.lastmod
            });
        } else {
            unchanged.push(url);
        }
    }

    for (const [url, prev] of prevMap.entries()) {
        if (!currMap.has(url)) {
            removed.push({ url, lastmod: prev.lastmod || null });
        }
    }

    return {
        counts: {
            total: currMap.size,
            added: added.length,
            modified: modified.length,
            removed: removed.length,
            unchanged: unchanged.length
        },
        added,
        modified,
        removed
    };
}

function writeSnapshotAndDiff({ sitemapRootDir, outputFolder, siteId, entries }) {
    const siteSnapshotsDir = path.resolve(process.cwd(), sitemapRootDir, outputFolder, siteId);
    fs.mkdirSync(siteSnapshotsDir, { recursive: true });

    const previousDir = getLatestSnapshotDir(siteSnapshotsDir);
    let previousEntries = [];
    if (previousDir) {
        try {
            const parsed = JSON.parse(fs.readFileSync(path.join(previousDir, "urls.json"), "utf8"));
            previousEntries = parsed.entries || [];
        } catch {
            previousEntries = [];
        }
    }

    const timestamp = formatTimestampFolder();
    const snapshotDir = path.join(siteSnapshotsDir, timestamp);
    fs.mkdirSync(snapshotDir, { recursive: true });

    const generatedAt = new Date().toISOString();
    const diff = computeSitemapDiff(previousEntries, entries);

    fs.writeFileSync(
        path.join(snapshotDir, "urls.json"),
        JSON.stringify({ siteId, generatedAt, count: entries.length, entries }, null, 2),
        "utf8"
    );

    fs.writeFileSync(
        path.join(snapshotDir, `diff-${timestamp}.json`),
        JSON.stringify(
            {
                siteId,
                generatedAt,
                comparedAgainst: previousDir ? path.basename(previousDir) : null,
                ...diff
            },
            null,
            2
        ),
        "utf8"
    );

    pruneOldSnapshots(siteSnapshotsDir, 2);

    return { snapshotDir, diff };
}

module.exports = {
    writeSnapshotAndDiff
};