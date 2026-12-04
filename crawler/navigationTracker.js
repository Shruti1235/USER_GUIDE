const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { isDownloadUrl } = require("./common/urlManager");

const DOCUMENTATION_SECTIONS = [
    "Website Landing Page",
    "Authentication",
    "Dashboard",
    "Website Navigation & Features",
    "User Profile & Account Settings",
    "Additional Workflows"
];

const SUBSECTION_ORDER = [
    "Accounts",
    "Customer Content",
    "Data Management",
    "Ingestion Schedule",
    "Invoices & Payments",
    "Notifications",
    "Downloads"
];

function hash(value) {
    return crypto.createHash("sha1").update(value).digest("hex").slice(0, 12);
}

function cleanText(value) {
    return String(value || "").replace(/\s+/g, " ").trim();
}

function escapeMermaid(value) {
    return String(value || "Unknown")
        .replace(/[\r\n]+/g, " ")
        .replace(/"/g, "'")
        .replace(/\[/g, "(")
        .replace(/\]/g, ")");
}

function classifyPage(page) {
    const url = page.url || "";
    const label = `${page.title || ""} ${page.captureLabel || ""} ${url}`
        .toLowerCase();
    let pathname = "";

    try {
        pathname = new URL(url).pathname.toLowerCase();
    } catch {
        pathname = "";
    }

    if (
        pathname === "/" ||
        /^\/home\/?$/.test(pathname) ||
        /\b(homepage|landing page)\b/.test(label)
    ) {
        return {
            section: "Website Landing Page",
            journeyStage: "landing"
        };
    }

    if (
        /login|log-in|sign-?up|register|create-account|forgot|reset-password/
            .test(label)
    ) {
        return {
            section: "Authentication",
            journeyStage: "authentication"
        };
    }

    if (
        /profile|user-settings|change-password|account-settings/
            .test(label)
    ) {
        return {
            section: "User Profile & Account Settings",
            journeyStage: "account-settings"
        };
    }

    if (
        /dashboard|accounts-home/.test(label) ||
        /dashboard/.test(pathname)
    ) {
        return {
            section: "Dashboard",
            journeyStage: "dashboard"
        };
    }

    if (
        /company-details|point-of-contact|business-overview|publish|workflow-step/
            .test(label)
    ) {
        return {
            section: "Additional Workflows",
            journeyStage: "additional-workflows"
        };
    }

    return {
        section: "Website Navigation & Features",
        journeyStage: "application-features"
    };
}

function getSubsection(page) {
    const value = `${page.title || ""} ${page.captureLabel || ""} ${page.url || ""}`
        .toLowerCase();
    const matches = [
        ["Invoices & Payments", /invoice|payment|billing/],
        ["Customer Content", /customer-content|customer content/],
        ["Ingestion Schedule", /ingestion|schedule/],
        ["Data Management", /data-management|data management|\/data\//],
        ["Notifications", /notification/],
        ["Downloads", /download/],
        ["Accounts", /account|client|user-administration/]
    ];

    const found = matches.find(([, pattern]) => pattern.test(value));
    return found ? found[0] : null;
}

class NavigationTracker {
    constructor({ portalId, outputRoot, site }) {
        this.portalId = portalId;
        this.portalOutputRoot = path.join(
            path.resolve(process.cwd(), outputRoot || "output"),
            portalId
        );
        this.navigationRoot = path.join(this.portalOutputRoot, "navigation");
        this.authRequired = Boolean(site?.auth?.enabled);
        this.pages = new Map();
        this.pageIdsByUrl = new Map();
        this.relationships = [];
        this.menuGroups = new Map();
        this.history = [];
        this.sequence = 0;
        this.relationshipSequence = 0;
        this.lastVisitedPageId = null;
        this.finalized = false;
    }

    initialize() {
        return this;
    }

    warn(operation, error) {
        const message = error && error.message
            ? error.message
            : String(error);
        console.warn(
            `${this.portalId} navigation tracking ${operation} failed: ${message}`
        );
    }

    safely(operation, callback) {
        try {
            return callback();
        } catch (error) {
            this.warn(operation, error);
            return null;
        }
    }

    canonicalUrl(value) {
        if (!value) {
            return null;
        }

        try {
            const url = new URL(value);
            url.hash = "";
            return url.href;
        } catch {
            return null;
        }
    }

    pageForUrl(url, discoveryLabel = null) {
        const canonical = this.canonicalUrl(url);
        if (!canonical) {
            return null;
        }

        let pageId = this.pageIdsByUrl.get(canonical);
        if (pageId) {
            const existing = this.pages.get(pageId);
            if (existing && !existing.discoveryLabel && discoveryLabel) {
                existing.discoveryLabel = cleanText(discoveryLabel);
            }
            return existing;
        }

        pageId = `page-${hash(canonical)}`;
        const page = {
            pageId,
            url: canonical,
            title: null,
            discoveryLabel: cleanText(discoveryLabel) || null,
            visited: false,
            firstSequence: null,
            lastSequence: null,
            captures: [],
            interactions: []
        };
        this.pageIdsByUrl.set(canonical, pageId);
        this.pages.set(pageId, page);
        return page;
    }

    relativeOutputPath(filePath) {
        if (!filePath) {
            return null;
        }

        const absolutePath = path.resolve(filePath);
        const relativePath = path.relative(
            this.portalOutputRoot,
            absolutePath
        );

        if (
            !relativePath ||
            relativePath === ".." ||
            relativePath.startsWith(`..${path.sep}`) ||
            path.isAbsolute(relativePath)
        ) {
            return null;
        }

        return relativePath.split(path.sep).join("/");
    }

    recordRelationship({
        fromUrl,
        toUrl,
        actionType = "direct-navigation",
        navigationMethod = "direct-url",
        triggerText = null,
        elementType = null,
        observedOnly = true
    }) {
        return this.safely("record relationship", () => {
            const target = this.pageForUrl(toUrl, triggerText);
            const source = fromUrl ? this.pageForUrl(fromUrl) : null;

            if (!target || (source && source.pageId === target.pageId)) {
                return null;
            }

            const normalizedTrigger = cleanText(triggerText) || null;
            const key = [
                source?.pageId || "",
                target.pageId,
                actionType,
                navigationMethod,
                normalizedTrigger || ""
            ].join("|");
            let relationship = this.relationships.find(
                item => item.key === key
            );

            if (!relationship) {
                relationship = {
                    key,
                    relationshipId: `edge-${hash(key)}`,
                    fromPageId: source?.pageId || null,
                    toPageId: target.pageId,
                    actionType,
                    navigationMethod,
                    triggerText: normalizedTrigger,
                    elementType: elementType || null,
                    observedAt: new Date().toISOString(),
                    sequence: ++this.relationshipSequence,
                    traversed: false
                };
                this.relationships.push(relationship);
            }

            if (!observedOnly) {
                relationship.traversed = true;
            }

            return relationship;
        });
    }

    recordNavigation(details = {}) {
        return this.safely("record navigation", () =>
            this.recordRelationship(details)
        );
    }

    ensureStructuredDataParents() {
        if (this.portalId === "admin") return;

        const listingUrlFor = pageUrl => {
            let pathname;
            try {
                pathname = new URL(pageUrl).pathname;
            } catch {
                return null;
            }
            const match = pathname.match(/^\/data\/([^/]+)\/.+$/i);
            if (!match) return null;

            const endpoint = match[1];
            const last = endpoint.match(/[^-]+$/)?.[0] || endpoint;
            let pluralLast;
            if (/(?:s|x|z|ch|sh)$/i.test(last)) {
                pluralLast = `${last}es`;
            } else if (/[^aeiou]y$/i.test(last)) {
                pluralLast = `${last.slice(0, -1)}ies`;
            } else {
                pluralLast = `${last}s`;
            }
            return `${new URL(pageUrl).origin}/data/${endpoint.slice(0, -last.length)}${pluralLast}`;
        };

        for (const page of this.pages.values()) {
            const listingUrl = listingUrlFor(page.url);
            const listing = listingUrl && this.pageIdsByUrl.has(listingUrl)
                ? this.pages.get(this.pageIdsByUrl.get(listingUrl))
                : null;
            if (!listing) continue;

            const hasParent = this.relationships.some(edge =>
                edge.fromPageId === listing.pageId && edge.toPageId === page.pageId
            );
            if (hasParent) continue;

            this.recordNavigation({
                fromUrl: listing.url,
                toUrl: page.url,
                actionType: "data-detail",
                navigationMethod: "url-structure",
                triggerText: `${listing.title || listing.discoveryLabel || "Listing"} detail`,
                elementType: "data-record",
                observedOnly: true
            });
        }
    }

    recordSiteHierarchy(navigation, pageUrl) {
        return this.safely("record site hierarchy", () => {
            if (!Array.isArray(navigation)) {
                return;
            }

            let pageOrigin;
            try {
                pageOrigin = new URL(pageUrl).origin;
            } catch {
                return;
            }

            navigation.forEach((group, index) => {
                const label = cleanText(
                    group.ariaLabel ||
                    group.title ||
                    group.id ||
                    `Navigation ${index + 1}`
                );
                const groupKey = `${pageOrigin}|${label.toLowerCase()}`;
                let menu = this.menuGroups.get(groupKey);

                if (!menu) {
                    menu = {
                        label,
                        origin: pageOrigin,
                        links: []
                    };
                    this.menuGroups.set(groupKey, menu);
                }

                for (const link of group.links || []) {
                    let href;
                    try {
                        const url = new URL(link.href, pageUrl);
                        if (url.origin !== pageOrigin) {
                            continue;
                        }
                        url.hash = "";
                        href = url.href;
                    } catch {
                        continue;
                    }
                    if (isDownloadUrl(href)) {
                        continue;
                    }

                    const text = cleanText(link.text) || href;
                    if (!menu.links.some(item => item.url === href)) {
                        menu.links.push({
                            label: text,
                            url: href,
                            pageId: this.pageForUrl(href, text)?.pageId || null
                        });
                    }

                    this.recordRelationship({
                        fromUrl: pageUrl,
                        toUrl: href,
                        actionType: "menu-navigation",
                        navigationMethod: "menu",
                        triggerText: text,
                        elementType: "link",
                        observedOnly: true
                    });
                }
            });
        });
    }

    async observeNavigation(page) {
        try {
            const groups = await page.locator(
                "nav, [role='navigation'], [role='menubar']"
            ).evaluateAll(elements => elements.map((element, index) => ({
                ariaLabel: element.getAttribute("aria-label") || "",
                title: element.getAttribute("title") || "",
                id: element.id || "",
                links: Array.from(element.querySelectorAll("a[href]"))
                    .map(link => ({
                        text: (link.innerText || "").replace(/\s+/g, " ").trim(),
                        href: link.href
                    }))
            })));
            this.recordSiteHierarchy(groups, page.url());
        } catch (error) {
            this.warn("observe navigation DOM", error);
        }
    }

    interactionFor(pageData, context, page) {
        if (context?.interaction) {
            return context.interaction;
        }
        if (pageData.interaction) {
            return pageData.interaction;
        }
        if (context?.interactionType) {
            return {
                type: context.interactionType,
                label: context.label || page.captureLabel || page.title
            };
        }
        return null;
    }

    recordPage(pageData, outputPaths = {}, context = {}) {
        return this.safely("record page", () => {
            const url = this.canonicalUrl(
                context.interaction?.parentUrl ||
                pageData?.pageInfo?.url
            );
            if (!url) {
                return null;
            }

            const page = this.pageForUrl(url, pageData.captureLabel);
            const isNew = !page.visited;
            const title = cleanText(pageData.pageInfo?.title);
            if (title) {
                page.title = title;
            }

            const suppliedInteraction = this.interactionFor(
                pageData,
                context,
                page
            );
            const interaction = suppliedInteraction ||
                (context.captureType === "state"
                    ? {
                        type: context.interactionType || "state",
                        label: context.label || pageData.captureLabel
                    }
                    : null);
            const isInteraction = Boolean(interaction) && !isNew;
            const capture = {
                jsonPath: this.relativeOutputPath(outputPaths.jsonPath),
                screenshotPath: this.relativeOutputPath(
                    outputPaths.screenshotPath
                ),
                captureLabel: cleanText(pageData.captureLabel) || null
            };

            if (isInteraction) {
                page.interactions.push({
                    ...capture,
                    type: cleanText(interaction.type) || "interaction",
                    label: cleanText(interaction.label) ||
                        capture.captureLabel ||
                        "Interaction"
                });
            } else {
                page.captures.push(capture);
            }

            if (Array.isArray(pageData.navigation)) {
                this.recordSiteHierarchy(pageData.navigation, url);
            }

            const pendingRelationship = this.relationships.find(
                relationship =>
                    relationship.toPageId === page.pageId &&
                    !relationship.traversed
            );
            if (pendingRelationship) {
                pendingRelationship.traversed = true;
            } else if (
                isNew &&
                this.lastVisitedPageId &&
                this.lastVisitedPageId !== page.pageId
            ) {
                const previous = this.pages.get(this.lastVisitedPageId);
                this.recordRelationship({
                    fromUrl: previous?.url,
                    toUrl: page.url,
                    actionType: "direct-navigation",
                    navigationMethod: "page.goto"
                });
                const directRelationship = this.relationships.find(
                    relationship =>
                        relationship.fromPageId === this.lastVisitedPageId &&
                        relationship.toPageId === page.pageId
                );
                if (directRelationship) {
                    directRelationship.traversed = true;
                }
            } else if (isNew && !this.lastVisitedPageId) {
                const firstPageStage = this.pageSection(page).journeyStage;
                this.recordRelationship({
                    fromUrl: null,
                    toUrl: page.url,
                    actionType: firstPageStage === "authentication"
                        ? "authentication"
                        : "landing-page",
                    navigationMethod: "page.goto",
                    observedOnly: false
                });
            }

            this.sequence++;
            const inferred = classifyPage({
                url: page.url,
                title: page.title,
                captureLabel: pageData.captureLabel
            });
            const event = isInteraction
                ? {
                    type: "interaction",
                    sequence: this.sequence,
                    timestamp: new Date().toISOString(),
                    portal: this.portalId,
                    pageId: page.pageId,
                    url: page.url,
                    pageTitle: page.title,
                    interactionType:
                        cleanText(interaction.type) || "interaction",
                    label: cleanText(interaction.label) ||
                        capture.captureLabel ||
                        "Interaction",
                    destinationUrl: interaction.destinationUrl || null,
                    capture: capture.jsonPath
                }
                : {
                    type: "page_visit",
                    sequence: this.sequence,
                    timestamp: new Date().toISOString(),
                    portal: this.portalId,
                    pageId: page.pageId,
                    url: page.url,
                    pageTitle: page.title,
                    isNew,
                    navigationType: pendingRelationship?.actionType ||
                        context.navigationType ||
                        (inferred.section === "Website Landing Page"
                            ? "landing-page"
                            : inferred.section === "Authentication"
                                ? "authentication"
                                : "direct-navigation"),
                    navigationMethod:
                        pendingRelationship?.navigationMethod ||
                        context.navigationMethod ||
                        "page.goto",
                    parentPageId:
                        pendingRelationship?.fromPageId || null,
                    triggerText:
                        pendingRelationship?.triggerText || null
                };
            this.history.push(event);

            if (!page.firstSequence) {
                page.firstSequence = this.sequence;
            }
            page.lastSequence = this.sequence;
            page.visited = true;
            if (!isInteraction) {
                this.lastVisitedPageId = page.pageId;
            }

            pageData.documentationMetadata = this.metadataFor(
                page,
                null
            );
            return page;
        });
    }

    recordInteraction(details = {}) {
        return this.safely("record interaction", () => {
            const parentUrl = details.parentUrl || details.pageUrl;
            const page = this.pageForUrl(parentUrl);
            if (!page) {
                return null;
            }

            this.sequence++;
            const interaction = {
                type: cleanText(details.type) || "interaction",
                sequence: this.sequence,
                timestamp: new Date().toISOString(),
                portal: this.portalId,
                pageId: page.pageId,
                url: page.url,
                pageTitle: page.title,
                label: cleanText(details.label) || "Interaction",
                elementType: details.elementType || null,
                destinationUrl: details.destinationUrl || null,
                capture: details.capture || null
            };
            page.interactions.push(interaction);
            this.history.push(interaction);

            if (details.destinationUrl) {
                this.recordNavigation({
                    fromUrl: page.url,
                    toUrl: details.destinationUrl,
                    actionType: details.type || "interaction-navigation",
                    navigationMethod: "interaction",
                    triggerText: details.label,
                    elementType: details.elementType,
                    observedOnly: false
                });
            }
            return interaction;
        });
    }

    pageSection(page) {
        return classifyPage(page);
    }

    navigationParents(pageId) {
        return this.relationships
            .filter(edge =>
                edge.toPageId === pageId &&
                edge.fromPageId &&
                this.pages.has(edge.fromPageId)
            )
            .sort((a, b) => a.sequence - b.sequence);
    }

    navigationChildren(pageId) {
        return this.relationships
            .filter(edge =>
                edge.fromPageId === pageId &&
                this.pages.has(edge.toPageId)
            )
            .sort((a, b) => a.sequence - b.sequence);
    }

    navigationPath(pageId) {
        const roots = [...this.pages.values()].filter(page =>
            page.visited &&
            this.pageSection(page).section === "Website Landing Page"
        );
        if (roots.some(page => page.pageId === pageId)) {
            const root = roots.find(page => page.pageId === pageId);
            return [root.title || root.discoveryLabel].filter(Boolean);
        }

        const queue = roots.map(page => ({
            pageId: page.pageId,
            path: [page.pageId]
        }));
        const visited = new Set(roots.map(page => page.pageId));

        while (queue.length > 0) {
            const current = queue.shift();
            for (const edge of this.navigationChildren(current.pageId)) {
                if (visited.has(edge.toPageId)) {
                    continue;
                }
                const pathIds = [...current.path, edge.toPageId];
                if (edge.toPageId === pageId) {
                    return pathIds.map(id => {
                        const page = this.pages.get(id);
                        return page?.title || page?.discoveryLabel;
                    }).filter(Boolean);
                }
                visited.add(edge.toPageId);
                queue.push({ pageId: edge.toPageId, path: pathIds });
            }
        }
        return [];
    }

    metadataFor(page, guideOrder) {
        const classification = this.pageSection(page);
        const parentPagesById = new Map();
        for (const edge of this.navigationParents(page.pageId)) {
            const parent = this.pages.get(edge.fromPageId);
            if (!parent) continue;
            if (!parentPagesById.has(parent.pageId)) {
                parentPagesById.set(parent.pageId, {
                    pageId: parent.pageId,
                    pageName: parent.title || parent.discoveryLabel || "Unknown",
                    url: parent.url,
                    ways: []
                });
            }
            parentPagesById.get(parent.pageId).ways.push({
                actionType: edge.actionType,
                navigationMethod: edge.navigationMethod,
                triggerText: edge.triggerText,
                elementType: edge.elementType,
                traversed: edge.traversed
            });
        }
        const parentPages = [...parentPagesById.values()];
        const parent = parentPages[0] || null;
        const children = [...new Set(
            this.navigationChildren(page.pageId)
                .map(edge => {
                    const child = this.pages.get(edge.toPageId);
                    return child?.title || child?.discoveryLabel;
                })
                .filter(Boolean)
        )];

        return {
            pageId: page.pageId,
            section: classification.section,
            subsection: getSubsection(page),
            pageName: page.title || page.discoveryLabel || "Unknown",
            journeyStage: classification.journeyStage,
            parentPage: parent?.pageName || null,
            parentPages,
            childPages: children,
            navigationPath: this.navigationPath(page.pageId),
            guideOrder,
            accessType: this.authRequired ? "authenticated" : "public"
        };
    }

    buildNavigationGuide() {
        const parentsByChild = new Map();
        const childrenByParent = new Map();

        for (const edge of this.relationships) {
            if (!edge.fromPageId) continue;
            const parent = this.pages.get(edge.fromPageId);
            const child = this.pages.get(edge.toPageId);
            if (!parent || !child) continue;

            const way = {
                relationshipId: edge.relationshipId,
                actionType: edge.actionType,
                navigationMethod: edge.navigationMethod,
                triggerText: edge.triggerText,
                elementType: edge.elementType,
                traversed: edge.traversed
            };
            if (!parentsByChild.has(child.pageId)) {
                parentsByChild.set(child.pageId, new Map());
            }
            const childParents = parentsByChild.get(child.pageId);
            if (!childParents.has(parent.pageId)) {
                childParents.set(parent.pageId, {
                    pageId: parent.pageId,
                    pageName: parent.title || parent.discoveryLabel || "Unknown",
                    url: parent.url,
                    ways: []
                });
            }
            childParents.get(parent.pageId).ways.push(way);

            if (!childrenByParent.has(parent.pageId)) {
                childrenByParent.set(parent.pageId, new Map());
            }
            const parentChildren = childrenByParent.get(parent.pageId);
            if (!parentChildren.has(child.pageId)) {
                parentChildren.set(child.pageId, {
                    pageId: child.pageId,
                    pageName: child.title || child.discoveryLabel || "Unknown",
                    url: child.url,
                    visited: child.visited,
                    ways: []
                });
            }
            parentChildren.get(child.pageId).ways.push(way);
        }

        const pages = [...this.pages.values()].map(page => ({
            pageId: page.pageId,
            pageName: page.title || page.discoveryLabel || "Unknown",
            url: page.url,
            visited: page.visited,
            captures: [
                ...page.captures.map(capture => ({ ...capture, type: "page" })),
                ...page.interactions.map(capture => ({ ...capture, type: "interaction" }))
            ],
            parents: [...(parentsByChild.get(page.pageId)?.values() || [])],
            children: [...(childrenByParent.get(page.pageId)?.values() || [])]
        }));

        const multipleParentPages = pages
            .filter(page => page.parents.length > 1)
            .map(page => ({
                pageId: page.pageId,
                pageName: page.pageName,
                url: page.url,
                parentPageIds: page.parents.map(parent => parent.pageId)
            }));

        return {
            portal: this.portalId,
            source: this.rebuildOnly
                ? "rebuilt-from-captured-json"
                : "crawler-observations",
            description: "Each page lists every observed parent and child route. A route can be available without having been traversed during the crawl.",
            summary: {
                visitedPages: pages.filter(page => page.visited).length,
                discoveredPages: pages.length,
                pagesWithMultipleParents: multipleParentPages.length
            },
            pages,
            pagesWithMultipleParents: multipleParentPages,
            entryRoutes: this.relationships
                .filter(edge => !edge.fromPageId)
                .map(edge => ({
                relationshipId: edge.relationshipId,
                toPageId: edge.toPageId,
                toPageName: this.pages.get(edge.toPageId)?.title ||
                    this.pages.get(edge.toPageId)?.discoveryLabel || "Unknown",
                toUrl: this.pages.get(edge.toPageId)?.url || null,
                actionType: edge.actionType,
                navigationMethod: edge.navigationMethod,
                triggerText: edge.triggerText,
                elementType: edge.elementType,
                sequence: edge.sequence,
                traversed: edge.traversed
            }))
        };
    }

    documentationPages() {
        return [...this.pages.values()]
            .filter(page => page.visited)
            .map(page => ({
                page,
                classification: this.pageSection(page),
                subsection: getSubsection(page)
            }));
    }

    documentationOrder(pages) {
        const sectionIndex = new Map(
            DOCUMENTATION_SECTIONS.map((section, index) => [section, index])
        );
        const subsectionIndex = new Map(
            SUBSECTION_ORDER.map((section, index) => [section, index])
        );

        return pages.sort((left, right) => {
            const sectionDifference =
                sectionIndex.get(left.classification.section) -
                sectionIndex.get(right.classification.section);
            if (sectionDifference !== 0) {
                return sectionDifference;
            }

            const leftSubsection = subsectionIndex.has(left.subsection)
                ? subsectionIndex.get(left.subsection)
                : SUBSECTION_ORDER.length;
            const rightSubsection = subsectionIndex.has(right.subsection)
                ? subsectionIndex.get(right.subsection)
                : SUBSECTION_ORDER.length;
            if (leftSubsection !== rightSubsection) {
                return leftSubsection - rightSubsection;
            }

            const titleDifference = (left.page.title || "")
                .localeCompare(right.page.title || "");
            return titleDifference ||
                left.page.url.localeCompare(right.page.url);
        });
    }

    updatePageJsonFiles(orderedPages) {
        orderedPages.forEach(({ page }, index) => {
            const metadata = this.metadataFor(page, index + 1);
            const references = [
                ...page.captures,
                ...page.interactions
            ];
            const written = new Set();

            for (const reference of references) {
                if (!reference.jsonPath || written.has(reference.jsonPath)) {
                    continue;
                }
                written.add(reference.jsonPath);

                const absolutePath = path.resolve(
                    this.portalOutputRoot,
                    reference.jsonPath
                );
                if (
                    !absolutePath.startsWith(
                        `${this.portalOutputRoot}${path.sep}`
                    ) ||
                    !fs.existsSync(absolutePath)
                ) {
                    continue;
                }

                this.safely("update page metadata", () => {
                    const pageData = JSON.parse(
                        fs.readFileSync(absolutePath, "utf8")
                    );
                    pageData.documentationMetadata = metadata;
                    const temporaryPath = `${absolutePath}.tmp`;
                    fs.writeFileSync(
                        temporaryPath,
                        JSON.stringify(pageData, null, 2),
                        "utf8"
                    );
                    fs.renameSync(temporaryPath, absolutePath);
                });
            }
        });
    }

    buildDocumentationStructure(orderedPages) {
        const sectionMap = new Map();
        const guideOrderByPageId = new Map(
            orderedPages.map(({ page }, index) => [
                page.pageId,
                index + 1
            ])
        );

        for (const { page, classification, subsection } of orderedPages) {
            if (!sectionMap.has(classification.section)) {
                sectionMap.set(classification.section, new Map());
            }
            const subsections = sectionMap.get(classification.section);
            const subsectionName = subsection || null;
            const key = subsectionName || "";
            if (!subsections.has(key)) {
                subsections.set(key, {
                    name: subsectionName,
                    pages: []
                });
            }

            const captures = [...page.captures, ...page.interactions];
            const jsonFiles = [...new Set(captures
                .map(capture => capture.jsonPath)
                .filter(file => file && fs.existsSync(
                    path.join(this.portalOutputRoot, file)
                )))];
            const screenshots = [...new Set(captures
                .map(capture => capture.screenshotPath)
                .filter(file => file && fs.existsSync(
                    path.join(this.portalOutputRoot, file)
                )))];
            const metadata = this.metadataFor(
                page,
                guideOrderByPageId.get(page.pageId)
            );

            subsections.get(key).pages.push({
                pageId: page.pageId,
                pageName: page.title || page.discoveryLabel || "Unknown",
                url: page.url,
                guideOrder: metadata.guideOrder,
                parentPage: metadata.parentPage,
                childPages: metadata.childPages,
                navigationPath: metadata.navigationPath,
                jsonFiles,
                screenshots,
                interactions: page.interactions.map(interaction => ({
                    type: interaction.type,
                    label: interaction.label,
                    jsonPath: interaction.jsonPath,
                    screenshotPath: interaction.screenshotPath
                }))
            });
        }

        return DOCUMENTATION_SECTIONS
            .filter(section => sectionMap.has(section))
            .map((section, sectionIndex) => ({
                name: section,
                guideOrder: sectionIndex + 1,
                subsections: [...sectionMap.get(section).values()]
                    .filter(subsection => subsection.pages.length > 0)
                    .map((subsection, subsectionIndex) => ({
                        name: subsection.name,
                        guideOrder: subsectionIndex + 1,
                        pages: subsection.pages
                    }))
            }));
    }

    buildUserJourney(orderedPages) {
        const stageNames = [
            "landing",
            "authentication",
            "dashboard",
            "application-features",
            "account-settings",
            "additional-workflows"
        ];
        return {
            portal: this.portalId,
            stages: stageNames.map(stage => ({
                stage,
                pages: orderedPages
                    .filter(item =>
                        item.classification.journeyStage === stage
                    )
                    .map(({ page }) => ({
                        pageId: page.pageId,
                        pageName: page.title || page.discoveryLabel,
                        url: page.url
                    }))
            })).filter(item => item.pages.length > 0),
            observedEvents: this.history
        };
    }

    buildMermaid() {
        const lines = ["flowchart TD"];
        for (const page of this.pages.values()) {
            lines.push(
                `  ${page.pageId}["${escapeMermaid(
                    page.title || page.discoveryLabel || page.url
                )}"]`
            );
        }
        for (const edge of this.relationships) {
            if (!edge.fromPageId) {
                continue;
            }
            const arrow = edge.traversed ? "-->" : "-.->";
            const label = escapeMermaid(
                edge.triggerText || edge.actionType
            );
            lines.push(
                `  ${edge.fromPageId} ${arrow}|${label}| ${edge.toPageId}`
            );
        }
        return `${lines.join("\n")}\n`;
    }

    writeFile(fileName, data) {
        const outputPath = path.join(this.navigationRoot, fileName);
        const temporaryPath = `${outputPath}.tmp`;
        fs.writeFileSync(
            temporaryPath,
            typeof data === "string" ? data : JSON.stringify(data, null, 2),
            "utf8"
        );
        fs.renameSync(temporaryPath, outputPath);
    }

    finalize() {
        if (this.finalized) {
            return;
        }
        this.finalized = true;

        this.ensureStructuredDataParents();

        this.safely("finalize files", () => {
            fs.mkdirSync(this.navigationRoot, { recursive: true });

            const orderedPages = this.documentationOrder(
                this.documentationPages()
            );
            this.updatePageJsonFiles(orderedPages);

            const visitedPages = [...this.pages.values()]
                .filter(page => page.visited)
                .map(page => ({
                    pageId: page.pageId,
                    url: page.url,
                    title: page.title,
                    firstSequence: page.firstSequence,
                    lastSequence: page.lastSequence,
                    captures: page.captures,
                    interactions: page.interactions
                }));

            const siteHierarchy = {
                portal: this.portalId,
                menus: [...this.menuGroups.values()],
                pageRelationships: this.relationships
                    .filter(edge => edge.fromPageId)
                    .map(edge => ({
                        relationshipId: edge.relationshipId,
                        parentPageId: edge.fromPageId,
                        childPageId: edge.toPageId,
                        actionType: edge.actionType,
                        navigationMethod: edge.navigationMethod,
                        triggerText: edge.triggerText,
                        elementType: edge.elementType,
                        traversed: edge.traversed
                    }))
            };

            const navigationFlow = {
                portal: this.portalId,
                pages: [...this.pages.values()].map(page => ({
                    pageId: page.pageId,
                    url: page.url,
                    title: page.title,
                    discoveryLabel: page.discoveryLabel,
                    visited: page.visited
                })),
                relationships: this.relationships.map(edge => ({
                    relationshipId: edge.relationshipId,
                    fromPageId: edge.fromPageId,
                    toPageId: edge.toPageId,
                    actionType: edge.actionType,
                    navigationMethod: edge.navigationMethod,
                    triggerText: edge.triggerText,
                    elementType: edge.elementType,
                    sequence: edge.sequence,
                    timestamp: edge.observedAt,
                    traversed: edge.traversed
                }))
            };

            const files = [
                ["crawling-history.json", {
                    portal: this.portalId,
                    source: this.rebuildOnly
                        ? "rebuilt-from-captured-json"
                        : "crawler-observations",
                    events: this.history
                }],
                ["site-hierarchy.json", siteHierarchy],
                ["user-journey.json", this.buildUserJourney(orderedPages)],
                ["navigation-flow.json", navigationFlow],
                ["navigation-guide.json", this.buildNavigationGuide()],
                ["navigation-flow.mmd", this.buildMermaid()],
                ["documentation-structure.json", {
                    portal: this.portalId,
                    sections: this.buildDocumentationStructure(orderedPages)
                }]
            ];

            for (const [fileName, data] of files) {
                this.safely(`write ${fileName}`, () =>
                    this.writeFile(fileName, data)
                );
            }
        });
    }
}

function createNavigationTracker(portalId, outputRoot, site) {
    try {
        return new NavigationTracker({
            portalId,
            outputRoot,
            site
        }).initialize();
    } catch (error) {
        const message = error && error.message
            ? error.message
            : String(error);
        console.warn(
            `${portalId} navigation tracker could not initialize: ${message}`
        );
        return null;
    }
}

module.exports = {
    createNavigationTracker
};
