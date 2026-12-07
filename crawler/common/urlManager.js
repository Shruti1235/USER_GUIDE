function normalizeUrl(url, site, crawlerConfig) {
    try {
        const parsedUrl = new URL(url);

        // Allow only HTTP and HTTPS URLs.
        if (!["http:", "https:"].includes(parsedUrl.protocol)) {
            return null;
        }

        // Allow only URLs belonging to the starting website's domain.
        if (
            crawlerConfig.sameDomainOnly &&
            parsedUrl.hostname !== site.parsedStartUrl.hostname
        ) {
            return null;
        }

        // Remove URL fragments.
        parsedUrl.hash = "";

        // Remove configured tracking parameters.
        const ignoredParameters =
            crawlerConfig.ignoredQueryParameters || [];

        for (const parameter of ignoredParameters) {
            parsedUrl.searchParams.delete(parameter);
        }

        // Remove trailing slash except for homepage.
        if (parsedUrl.pathname !== "/") {
            parsedUrl.pathname = parsedUrl.pathname.replace(/\/+$/, "");
        }

        return parsedUrl.href;

    } catch {
        return null;
    }
}

function isDownloadUrl(value) {
    try {
        const url = new URL(value);
        let pathname = url.pathname;
        try {
            pathname = decodeURIComponent(pathname);
        } catch {
            // Keep the encoded path if it contains malformed escapes.
        }

        if (/(?:^|\/)documents(?:\/|$)/i.test(pathname)) {
            return true;
        }

        const hasDownloadParameter = Array.from(url.searchParams.entries())
            .some(([name, parameterValue]) =>
                name.toLowerCase() === "download" &&
                parameterValue.toLowerCase() === "true"
            );
        if (hasDownloadParameter) {
            return true;
        }

        return /\.(?:xlsx|xls|csv|pdf|zip|docx|png|jpg)$/i.test(
            pathname.replace(/\/+$/, "")
        );
    } catch {
        return false;
    }
}

function getDataDetailEndpoint(url) {
    try {
        const segments = new URL(url).pathname
            .split("/")
            .filter(Boolean)
            .map(s => s.toLowerCase());

        // Collapse multi-segment /data/<section>/<id...> detail pages (including IDs with extra slashes)
        if (
            segments.length >= 3 &&
            segments[0] === "data" &&
            segments[1] !== "wage-determination"
        ) {
            return segments[1];
        }

        // Collapse individual /resource/blog/<slug>, /resource/blogs/<slug>,
        // and /resource/<slug> pages down to 1 sample detail page (while keeping
        // plural /resources and /resources/* listing pages untouched).
        if (segments.length >= 2 && segments[0] === "resource") {
            return "resource-detail";
        }

        return null;
    } catch {
        return null;
    }
}

function getClientIdDetailEndpoint(url) {
    try {
        const parsedUrl = new URL(url);
        const segments = parsedUrl.pathname
            .split("/")
            .filter(Boolean);

        if (segments.length !== 1) {
            return null;
        }

        const hasIdParameter = Array.from(
            parsedUrl.searchParams.entries()
        ).some(([name, value]) => {
            const isIdParameter =
                /^id$/i.test(name) ||
                /(?:Id|ID)$/.test(name) ||
                /(?:_|-)id$/i.test(name);

            return isIdParameter && value.trim().length > 0;
        });

        return hasIdParameter ? segments[0].toLowerCase() : null;
    } catch {
        return null;
    }
}

function isWageDeterminationDetailUrl(url) {
    try {
        const segments = new URL(url).pathname
            .split("/")
            .filter(Boolean);

        return (
            (segments.length === 3 || segments.length === 4) &&
            segments[0].toLowerCase() === "data" &&
            segments[1].toLowerCase() === "wage-determination"
        );
    } catch {
        return false;
    }
}

function isLogoutLink(link) {
    const text = [
        link.text,
        link.href,
        link.title,
        link.ariaLabel
    ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();

    return /\b(logout|log out|signout|sign out|logoff|log off)\b/i.test(text);
}

function isLoginLink(link) {
    const text = [
        link.text,
        link.href,
        link.title,
        link.ariaLabel
    ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();

    return /\b(log[\s_-]*in|sign[\s_-]*in)\b/i.test(text);
}

module.exports = {
    normalizeUrl,
    isDownloadUrl,
    getDataDetailEndpoint,
    getClientIdDetailEndpoint,
    isWageDeterminationDetailUrl,
    isLogoutLink,
    isLoginLink
};