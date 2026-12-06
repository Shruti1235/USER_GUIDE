const { acceptCookieConsent } = require("./cookieConsent");

const DEFAULT_EXCLUDED_SELECTORS = [
    "header",
    "[role='banner']",
    "footer",
    "[role='contentinfo']",
    "#banner",
    "#footer",
    "nav.navbar",
    ".site-header",
    ".site-footer",
    "[class*='site-header' i]",
    "[class*='site-footer' i]",
    "[id*='header' i]",
    "[id*='footer' i]",
    "[class*='global-header' i]",
    "[class*='global-footer' i]",
    "[id*='CookiesBanner' i]",
    "[class*='cookie-banner' i]",
    "[class*='cookies-banner' i]",
    ".floating-triggers-container",
    "[class*='accessibility-menu' i]",
    "[id*='accessibility' i]",
    "a[href='#main-content']",
    ".skip-to-main"
];

async function extractPageData(page, options = {}) {
    await acceptCookieConsent(page);
    return await page.evaluate(({ evaluationOptions, defaultExcludedSelectors }) => {
        const MODAL_ROOT_SELECTOR = [
            ".modal.show",
            ".modal[style*='display: block']",
            "[role='dialog']:not([aria-hidden='true'])",
            "[aria-modal='true']",
            ".swal2-popup",
            ".ant-modal",
            ".MuiDialog-root",
            ".offcanvas.show"
        ].join(", ");

        function findTopmostModalRoot() {
            const visibleModals = Array.from(
                document.querySelectorAll(MODAL_ROOT_SELECTOR)
            ).filter(element => {
                const style = window.getComputedStyle(element);
                const bounds = element.getBoundingClientRect();
                return (
                    style.display !== "none" &&
                    style.visibility !== "hidden" &&
                    Number(style.opacity) !== 0 &&
                    bounds.width > 0 &&
                    bounds.height > 0
                );
            });

            visibleModals.sort((left, right) => {
                const leftZ = Number.parseInt(
                    window.getComputedStyle(left).zIndex,
                    10
                ) || 0;
                const rightZ = Number.parseInt(
                    window.getComputedStyle(right).zIndex,
                    10
                ) || 0;
                if (leftZ !== rightZ) {
                    return rightZ - leftZ;
                }
                if (left === right) {
                    return 0;
                }
                return left.compareDocumentPosition(right) &
                    Node.DOCUMENT_POSITION_FOLLOWING ? 1 : -1;
            });

            return visibleModals[0] || null;
        }

        const modalRoot = evaluationOptions?.topmostLayerOnly
            ? findTopmostModalRoot()
            : null;
        const extractionRoot = modalRoot || document;
        const customExcluded = Array.isArray(evaluationOptions?.excludeSelectors)
            ? evaluationOptions.excludeSelectors
            : [];
        const excludedSelectors = evaluationOptions?.includeHeaderFooter
            ? customExcluded
            : Array.from(new Set([...defaultExcludedSelectors, ...customExcluded]));

        function isInsideMainContent(element) {
            return Boolean(element.closest("main, [role='main'], #main-content, #content"));
        }

        function matchesChromeSelector(element, selector) {
            try {
                const matched = element.matches(selector)
                    ? element
                    : element.closest(selector);
                if (!matched) return false;
                if (
                    !evaluationOptions?.includeHeaderFooter &&
                    defaultExcludedSelectors.includes(selector) &&
                    isInsideMainContent(matched) &&
                    !matched.matches("main, [role='main'], #main-content, #content")
                ) {
                    return false;
                }
                return true;
            } catch {
                return false;
            }
        }

        function isExcluded(element) {
            if (element.closest("script, style, noscript, template")) {
                return true;
            }
            return excludedSelectors.some(selector =>
                matchesChromeSelector(element, selector)
            );
        }

        function getVisibleElements(selector) {
            return Array.from(extractionRoot.querySelectorAll(selector))
                .filter(element => !isExcluded(element));
        }

        function getText(element) {
            return (element?.innerText || element?.textContent || "")
                .replace(/\s+/g, " ")
                .trim();
        }

        function getAttributes(element) {
            return {
                id: element.id || null,
                className: typeof element.className === "string"
                    ? element.className
                    : null,
                role: element.getAttribute("role"),
                ariaLabel: element.getAttribute("aria-label"),
                title: element.getAttribute("title")
            };
        }

        // 1. PAGE INFORMATION
        const pageInfo = {
            url: window.location.href,
            title: document.title,
            language: document.documentElement.lang || null
        };

        // 2. SEO INFORMATION
        const seo = {
            description:
                extractionRoot.querySelector('meta[name="description"]')
                    ?.content || null,
            keywords:
                extractionRoot.querySelector('meta[name="keywords"]')
                    ?.content || null,
            author:
                extractionRoot.querySelector('meta[name="author"]')
                    ?.content || null,
            canonical:
                extractionRoot.querySelector('link[rel="canonical"]')
                    ?.href || null,
            robots:
                extractionRoot.querySelector('meta[name="robots"]')
                    ?.content || null,
            openGraph: {
                title:
                    extractionRoot.querySelector('meta[property="og:title"]')
                        ?.content || null,
                description:
                    extractionRoot.querySelector('meta[property="og:description"]')
                        ?.content || null,
                image:
                    extractionRoot.querySelector('meta[property="og:image"]')
                        ?.content || null,
                url:
                    extractionRoot.querySelector('meta[property="og:url"]')
                        ?.content || null
            }
        };

        // 3. HEADINGS
        const headings = getVisibleElements("h1, h2, h3, h4, h5, h6").map(element => ({
            tag: element.tagName.toLowerCase(),
            text: getText(element),
            ...getAttributes(element)
        })).filter(item => item.text);

        // 4. PARAGRAPHS
        const paragraphs = getVisibleElements("p").map(element => getText(element))
            .filter(Boolean);

        // 5. NAVIGATION MENUS (in-content navs only; header/footer navs excluded)
        const navigation = getVisibleElements("nav, [role='navigation']").map(nav => ({
            ...getAttributes(nav),
            text: getText(nav),
            links: Array.from(nav.querySelectorAll("a"))
                .filter(link => !isExcluded(link))
                .map(link => ({
                    text: getText(link),
                    href: link.href,
                    ...getAttributes(link)
                }))
        }));

        // 6. PAGE SECTIONS
        const sections = getVisibleElements(
            "main, section, article, [role='main']"
        ).map(element => ({
            tag: element.tagName.toLowerCase(),
            text: getText(element),
            ...getAttributes(element)
        })).filter(section => section.text);

        // 7. CONTENT LINKS (excludes header/footer links in saved JSON)
        const links = getVisibleElements("a[href]").map(link => ({
            text: getText(link),
            href: link.href,
            target: link.target || null,
            rel: link.rel || null,
            ...getAttributes(link)
        }));

        // 7b. ALL DISCOVERED LINKS (non-enumerable so JSON.stringify omits it,
        // while crawlerEngine.js still harvests header/footer links for crawling)
        const allDiscoveredLinks = Array.from(extractionRoot.querySelectorAll("a[href]"))
            .map(link => ({
                text: getText(link),
                href: link.href,
                target: link.target || null,
                rel: link.rel || null,
                ...getAttributes(link)
            }));

        // 8. CLICKABLE ELEMENTS
        const clickableElements = getVisibleElements(
            "button, [role='button'], input[type='button'], " +
            "input[type='submit'], [onclick]"
        ).map(element => {
            const text = getText(element) ||
                element.getAttribute("aria-label") ||
                element.getAttribute("title") || "";
            const normalizedText = text.toLowerCase();
            let purpose = null;

            if (normalizedText.includes("save")) {
                purpose = "Save or submit action; the crawler records this control but does not activate it.";
            } else if (normalizedText.includes("delete")) {
                purpose = "Delete action; the crawler records this control but does not execute deletion.";
            } else if (normalizedText.includes("deactivate")) {
                purpose = "Deactivate action; the crawler records this control but does not execute deactivation.";
            } else if (normalizedText.includes("edit")) {
                purpose = "Edit action; the crawler records this control but does not open an edit workflow.";
            } else if (normalizedText.includes("b2c")) {
                purpose = "B2C navigation; the crawler records this option but does not interact with it.";
            } else if (normalizedText.includes("logout") || normalizedText.includes("log out")) {
                purpose = "Logout control; the crawler records it but never activates it.";
            }

            return {
                tag: element.tagName.toLowerCase(),
                text,
                type: element.getAttribute("type"),
                disabled: element.disabled === true,
                href: element.href || null,
                formAction: element.form?.action || null,
                purpose,
                ...getAttributes(element)
            };
        });

        // 9. FORMS
        const forms = getVisibleElements("form").map(form => ({
            action: form.action || null,
            method: form.method || "get",
            ...getAttributes(form),
            fields: Array.from(
                form.querySelectorAll("input, textarea, select")
            ).filter(field => !isExcluded(field)).map(field => ({
                tag: field.tagName.toLowerCase(),
                type: field.type || null,
                name: field.name || null,
                id: field.id || null,
                placeholder: field.placeholder || null,
                required: field.required === true,
                disabled: field.disabled === true,
                ariaLabel: field.getAttribute("aria-label"),
                label: field.labels
                    ? Array.from(field.labels)
                        .map(label => getText(label))
                        .filter(Boolean)
                    : []
            }))
        }));

        // 10. INPUT FIELDS
        const inputs = getVisibleElements("input, textarea, select").map(field => ({
            tag: field.tagName.toLowerCase(),
            type: field.type || null,
            name: field.name || null,
            id: field.id || null,
            placeholder: field.placeholder || null,
            required: field.required === true,
            disabled: field.disabled === true,
            ariaLabel: field.getAttribute("aria-label"),
            ...getAttributes(field)
        }));

        // 11. IMAGES
        const images = getVisibleElements("img").map(image => ({
            src: image.src || null,
            alt: image.alt || null,
            title: image.title || null,
            width: image.naturalWidth || image.width || null,
            height: image.naturalHeight || image.height || null,
            loading: image.loading || null
        }));

        // 12. TABLES
        const tables = getVisibleElements("table").map((table, tableIndex) => ({
            index: tableIndex + 1,
            ...getAttributes(table),
            headers: Array.from(
                table.querySelectorAll("thead th")
            ).map(header => getText(header)),
            rows: Array.from(
                table.querySelectorAll("tr")
            ).map(row => ({
                cells: Array.from(
                    row.querySelectorAll("th, td")
                ).map(cell => getText(cell))
            })).filter(row => row.cells.length > 0)
        }));

        // 13. ACCESSIBILITY INFORMATION
        const accessibility = {
            landmarks: getVisibleElements(
                "nav, main, aside, [role='main'], [role='complementary']"
            ).map(element => ({
                tag: element.tagName.toLowerCase(),
                role: element.getAttribute("role"),
                ariaLabel: element.getAttribute("aria-label"),
                text: getText(element).slice(0, 1000)
            })),
            elementsWithoutAlt: getVisibleElements("img:not([alt])").map(image => ({
                src: image.src || null
            })),
            buttonsWithoutAccessibleName: getVisibleElements("button").filter(button =>
                !getText(button) &&
                !button.getAttribute("aria-label") &&
                !button.getAttribute("title")
            ).map(button => getAttributes(button))
        };

        // 14. STRUCTURED DATA (JSON-LD)
        const structuredData = getVisibleElements(
            'script[type="application/ld+json"]'
        ).map(script => {
            try {
                return JSON.parse(script.textContent);
            } catch {
                return {
                    error: "Invalid JSON-LD data"
                };
            }
        });

        // 14b. FAQ / ACCORDION ITEMS
        const faqs = [];
        getVisibleElements("details").forEach(item => {
            const question = getText(item.querySelector("summary"));
            const answer = (item.textContent || "").replace(/\s+/g, " ").trim()
                .replace(question, "").trim();
            if (question) faqs.push({ question, answer });
        });
        getVisibleElements(
            "[class*='faq' i] [aria-expanded][aria-controls], " +
            "[id*='faq' i] [aria-expanded][aria-controls], " +
            ".accordion [aria-expanded][aria-controls]"
        ).forEach(trigger => {
            const question = getText(trigger) || trigger.getAttribute("aria-label") || "";
            const panelId = trigger.getAttribute("aria-controls");
            const panel = panelId
                ? Array.from(extractionRoot.querySelectorAll("[id]"))
                    .find(element => element.id === panelId)
                : null;
            const answer = (panel?.textContent || "").replace(/\s+/g, " ").trim();
            if (question) faqs.push({ question, answer });
        });

        // 15. PAGE TEXT (excludes header, footer, scripts, styles, and hidden chrome)
        const sourceRoot = modalRoot ||
            document.querySelector("main, [role='main'], #main-content") ||
            document.body;
        const pageTextRoot = sourceRoot.cloneNode(true);
        pageTextRoot
            .querySelectorAll("script, style, noscript, template, svg, [hidden], [aria-hidden='true']")
            .forEach(element => element.remove());
        for (const selector of excludedSelectors) {
            try {
                pageTextRoot.querySelectorAll(selector).forEach(element => {
                    if (
                        !evaluationOptions?.includeHeaderFooter &&
                        defaultExcludedSelectors.includes(selector) &&
                        sourceRoot !== document.body &&
                        !element.matches("main, [role='main'], #main-content, #content")
                    ) {
                        return;
                    }
                    element.remove();
                });
            } catch {}
        }
        let pageText = (pageTextRoot.textContent || "")
            .replace(/\s+/g, " ")
            .trim();
        if (!pageText) {
            pageText = [
                ...headings.map(h => h.text),
                ...paragraphs
            ].join(" ").replace(/\s+/g, " ").trim();
        }

        return {
            pageInfo,
            seo,
            pageText,
            headings,
            paragraphs,
            navigation,
            sections,
            links,
            allDiscoveredLinks,
            clickableElements,
            forms,
            inputs,
            images,
            tables,
            faqs,
            accessibility,
            structuredData
        };
    }, {
        evaluationOptions: options,
        defaultExcludedSelectors: DEFAULT_EXCLUDED_SELECTORS
    }).then(data => {
        if (data && Array.isArray(data.allDiscoveredLinks)) {
            const allLinks = data.allDiscoveredLinks;
            delete data.allDiscoveredLinks;
            Object.defineProperty(data, "allDiscoveredLinks", {
                value: allLinks,
                enumerable: false,
                configurable: true
            });
        }
        return data;
    });
}

module.exports = {
    extractPageData
};