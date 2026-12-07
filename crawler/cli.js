function parseCliArgs(argv = process.argv.slice(2)) {
    const options = {
        siteName: null,
        full: false,
        force: false,
        dryRun: false,
        forceForgot: false,
        only: []
    };

    for (const rawArg of argv) {
        const arg = String(rawArg || "").trim();
        if (!arg) continue;

        if (arg === "--full") {
            options.full = true;
        } else if (arg === "--force") {
            options.force = true;
        } else if (arg === "--dry-run") {
            options.dryRun = true;
        } else if (arg === "--forgot" || arg === "--force-forgot") {
            options.forceForgot = true;
        } else if (arg.startsWith("--only=")) {
            const value = arg.slice("--only=".length).trim();
            if (value) {
                options.only.push(
                    ...value.split(",").map(item => item.trim()).filter(Boolean)
                );
            }
        } else if (!arg.startsWith("-")) {
            if (options.siteName) {
                throw new Error(
                    `Unexpected extra argument "${arg}". ` +
                    `Usage: node crawler.js [public|client|admin] [--full] [--force] [--only=/path] [--dry-run] [--forgot]`
                );
            }
            options.siteName = arg.toLowerCase();
        } else {
            throw new Error(`Unknown CLI flag "${arg}".`);
        }
    }

    return options;
}

function matchesOnlyPattern(urlString, onlyPatterns = []) {
    if (!onlyPatterns || onlyPatterns.length === 0) return true;

    let parsedTarget;
    try {
        parsedTarget = new URL(urlString);
    } catch {
        return false;
    }

    const targetFull = parsedTarget.href.replace(/\/+$/, "").toLowerCase();
    const targetPath = (parsedTarget.pathname.replace(/\/+$/, "") || "/").toLowerCase();

    return onlyPatterns.some(rawPattern => {
        const pattern = rawPattern.trim().toLowerCase();
        if (!pattern) return false;

        if (/^https?:\/\//i.test(pattern)) {
            const normPattern = pattern.replace(/\/+$/, "");
            return targetFull === normPattern || targetFull.startsWith(`${normPattern}/`);
        }

        const normPath = pattern.startsWith("/")
            ? (pattern.replace(/\/+$/, "") || "/")
            : `/${pattern.replace(/\/+$/, "")}`;

        if (normPath === "/") return targetPath === "/";
        return targetPath === normPath || targetPath.startsWith(`${normPath}/`);
    });
}

module.exports = {
    parseCliArgs,
    matchesOnlyPattern
};