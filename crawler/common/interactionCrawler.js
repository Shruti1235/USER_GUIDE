// Captures tabs, accordions and modals that live INSIDE a page.
// Each state gets its own JSON + screenshot, and any new links found in a
// state are returned so the engine can queue them. Runs for every site EXCEPT
// the ones listed in crawler.interactions.excludeSites (admin by default,
// because admin has its own custom logic).

const { extractPageData } = require("./dataExtractor");
const {
    waitForPageReady,
    saveScreenshot,
    captureFormScreenshots,
    shouldCaptureFormScreenshots
} = require("./screenshot");
const { savePageOutput } = require("./outputManager");

const crypto = require("crypto");

async function waitForCrawlPageReady(page, site) {
    if (site.id === "admin") {
        return waitForPageReady(page);
    }
    return waitForPageReady(page, {
        waitForStableContent: true,
        waitForDashboardData:
            site.id === "client" &&
            /^\/dashboard\/?$/.test(new URL(page.url()).pathname)
    });
}

const DEFAULTS = {
    enabled: true,
    excludeSites: ["admin"],
    maxPerPage: 25,
    tabs: true,
    // Accordions / FAQs are NOT opened one by one (too many JSON files for a user guide).
    // Their questions + answers are read straight from the DOM into the page JSON instead.
    accordions: false,
    modals: true,
    settleMs: 700,
    // Also treat groups of 2-8 sibling links/buttons with exactly one "active" item
    // (e.g. "Agencies | Vendors") as tabs, even without role="tab".
    detectTabLikeGroups: true,
    // Never click anything whose label matches these (records only).
    denyLabels: [
        "delete", "remove", "deactivate", "logout", "log out", "sign out",
        "save", "submit", "confirm", "send", "pay", "purchase", "subscribe",
        "reset", "clear all", "discard", "approve", "reject", "cancel subscription",
        // Filters are never opened: not as modals, tabs or toggles.
        "filter", "filters", "keyword", "restore default", "cancel"
    ],
    // Plain buttons are only opened as modals if the label looks like "open something".
    modalTriggerKeywords: [
        "add", "new", "create", "view", "details", "detail", "preview", "open",
        "upload", "import", "export", "info", "help", "learn more",
        "schedule", "request", "contact", "compare", "share"
    ]
};

const TAB_SELECTOR = [
    "[role='tab']",
    "[data-toggle='tab']",
    "[data-bs-toggle='tab']",
    "[data-toggle='pill']",
    "[data-bs-toggle='pill']",
    ".nav-tabs .nav-link",
    ".nav-pills .nav-link",
    "[data-crawler-tab]"
].join(", ");

const CAROUSEL_SELECTOR = [
    "[aria-roledescription='carousel' i]",
    "[data-ride='carousel']",
    "[data-bs-ride='carousel']",
    "[class*='carousel' i]",
    "[class*='swiper' i]",
    "[class*='slick' i]",
    "[class*='owl-' i]",
    "[class*='splide' i]",
    "[class*='glide' i]"
].join(", ");

const ACCORDION_SELECTOR = [
    "[data-toggle='collapse']",
    "[data-bs-toggle='collapse']",
    "[aria-expanded='false'][aria-controls]",
    "summary"
].join(", ");

const MODAL_TRIGGER_SELECTOR = [
    "[data-toggle='modal']",
    "[data-bs-toggle='modal']",
    "[aria-haspopup='dialog']",
    "button",
    "[role='button']",
    "a[href='#']",
    "a[href^='javascript:']"
].join(", ");

const OPEN_MODAL_SELECTOR = [
    ".modal.show",
    ".modal[style*='display: block']",
    "[role='dialog']:not([aria-hidden='true'])",
    "[aria-modal='true']",
    ".swal2-popup",
    ".ant-modal",
    ".MuiDialog-root",
    ".offcanvas.show"
].join(", ");

const CLOSE_SELECTOR = [
    "[data-dismiss='modal']",
    "[data-bs-dismiss='modal']",
    "[data-bs-dismiss='offcanvas']",
    ".btn-close",
    "button.close",
    "[aria-label='Close' i]",
    "[aria-label='close' i]"
].join(", ");

let DETECT_TAB_GROUPS = true;

const slug = text => String(text || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40) || "item";

function pageSlug(url) {
    const parts = new URL(url).pathname.split("/").filter(Boolean);
    return slug(parts.join("-") || "home");
}

// Describe every candidate control in the page (runs in the browser).
async function listCandidates(page, selector, kind, onlyActive = false, denySource = "", actionSource = "") {
    return page.evaluate(({
        selector,
        kind,
        onlyActive,
        detectGroups,
        denySource,
        actionSource,
        carouselSelector
    }) => {
        const clean = s => (s || "").replace(/\s+/g, " ").trim();
        const isCarouselControl = element => {
            const label = clean(element.innerText) ||
                element.getAttribute("aria-label") ||
                element.getAttribute("title") || "";
            return Boolean(element.closest(carouselSelector)) ||
                /^(?:go to\s+)?slide(?:\s+\d+)?$/i.test(label);
        };
        const out = [];

        // Tag tab-like groups ("Agencies | Vendors") so they match the selector.
        document.querySelectorAll("[data-crawler-tab]")
            .forEach(e => e.removeAttribute("data-crawler-tab"));
        if (kind === "tab" && detectGroups) {
            const vis = e => {
                const r = e.getBoundingClientRect();
                const st = getComputedStyle(e);
                return r.width > 0 && r.height > 0 && st.display !== "none" && st.visibility !== "hidden";
            };
            const stateOf = n =>
                n.getAttribute("aria-selected") === "true" ||
                (!!n.getAttribute("aria-current") && n.getAttribute("aria-current") !== "false") ||
                /\b(active|selected|current)\b/i.test(typeof n.className === "string" ? n.className : "");
            const denyRe = denySource ? new RegExp(denySource, "i") : null;
            const actionRe = actionSource ? new RegExp(actionSource, "i") : null;
            const NATIVE_CLICK = "a, button, [role='button'], [tabindex]:not([tabindex='-1'])";
            const hasPointer = n => getComputedStyle(n).cursor === "pointer";
            // Plain divs/spans styled as tabs: outermost element showing a pointer cursor.
            const isClickable = n => n.matches(NATIVE_CLICK) ||
                (hasPointer(n) && !(n.parentElement && hasPointer(n.parentElement)));
            const sig = n => {
                const st = getComputedStyle(n);
                return [st.color, st.fontWeight, st.backgroundColor,
                    st.borderBottomColor, st.borderBottomWidth].join("|");
            };
            const seenGroups = new Set();
            document.querySelectorAll("a, button, [role='button'], [tabindex], li, span, div").forEach(clk => {
                if (!isClickable(clk) && !clk.querySelector(NATIVE_CLICK)) return;
                if (isCarouselControl(clk)) return;
                if (clk.closest(
                    "footer, [role='contentinfo'], body > header, [role='banner'], nav, aside, " +
                    "[role='navigation'], .modal, [role='dialog'], [aria-modal='true'], .pagination, .pager, " +
                    "[class*='breadcrumb' i], [class*='paginat' i], [class*='faq' i], .accordion, " +
                    "[class*='filter' i], [id*='filter' i]"
                )) return;
                if (!vis(clk)) return;
                let unit = clk;
                while (unit.parentElement && unit.parentElement !== document.body &&
                       unit.parentElement.children.length === 1) unit = unit.parentElement;
                const group = unit.parentElement;
                if (!group || seenGroups.has(group)) return;
                seenGroups.add(group);
                const items = Array.from(group.children).map(u => ({
                    u,
                    target: isClickable(u) ? u :
                        (u.querySelector("a, button, [role='button']") ||
                         Array.from(u.querySelectorAll("*")).find(isClickable) || null)
                }));
                if (items.length < 2 || items.length > 8) return;
                if (items.some(i => !i.target || !vis(i.target))) return;
                if (items.some(i =>
                    isCarouselControl(i.target) || isCarouselControl(i.u)
                )) return;
                const labels = items.map(i => clean(i.target.innerText) || i.target.getAttribute("aria-label") || "");
                if (labels.some(l => !l || l.length > 30)) return;
                if (labels.some(l => /\bfilters?\b/i.test(l))) return;   // Keyword | Filter mode toggles
                if (items.some(i => i.target.hasAttribute("aria-expanded") ||
                    /dropdown|collapse|modal/.test(i.target.getAttribute("data-toggle") || i.target.getAttribute("data-bs-toggle") || ""))) return;
                // Real page links are handled by the link queue, not as tabs.
                if (items.some(i => {
                    const h = i.target.tagName === "A" ? i.target.getAttribute("href") : null;
                    return h && !h.startsWith("#") && !/^javascript:/i.test(h);
                })) return;
                if (denyRe && labels.some(l => denyRe.test(l))) return;
                if (labels.some(l => /^(\d+|prev(ious)?|next|first|last|more|close|ok|\.{3}|…)$/i.test(l))) return;
                let states = items.map(i => stateOf(i.target) || stateOf(i.u));
                const marked = states.filter(Boolean).length;
                if (marked > 1) return;
                if (marked === 0) {
                    // No active class anywhere: accept only if the items look different
                    // (the open tab is usually coloured/bold), and not inside a form.
                    const looks = items.map(i => sig(i.target));
                    if (looks.every(x => x === looks[0]) || group.closest("form")) return;
                    // Toolbars like "Add | Export" are action buttons, not tabs.
                    if (actionRe && labels.some(l => actionRe.test(l))) return;
                    // Unknown which one is open: the default tab is skipped later by content hash.
                    states = items.map(() => false);
                }
                items.forEach((i, k) => i.target.setAttribute("data-crawler-tab", states[k] ? "active" : "inactive"));
            });
        }
        document.querySelectorAll(selector).forEach((el, i) => {
            const rect = el.getBoundingClientRect();
            const style = getComputedStyle(el);
            const visible = rect.width > 0 && rect.height > 0 &&
                style.visibility !== "hidden" && style.display !== "none";
            if (!visible) return;
            // Footer is excluded everywhere.
            if (el.closest("footer, [role='contentinfo']")) return;
            // Skip anything already inside an open modal.
            if (el.closest(".modal.show, [role='dialog'], [aria-modal='true']")) return;
            // FAQ blocks are never opened; their text is read from the DOM.
            if (el.closest("[class*='faq' i], [id*='faq' i]")) return;
            // Checkboxes / radios / switches are never clicked (one filter state is enough).
            if (el.matches("input[type='checkbox'], input[type='radio'], label, " +
                "[role='checkbox'], [role='radio'], [role='switch'], [aria-checked]") ||
                el.querySelector("input[type='checkbox'], input[type='radio']")) return;

            const label = clean(el.innerText) ||
                el.getAttribute("aria-label") || el.getAttribute("title") ||
                el.getAttribute("value") || "";
            if (kind === "tab" && isCarouselControl(el)) return;
            const type = (el.getAttribute("type") || "").toLowerCase();
            const href = el.getAttribute("href") || "";
            const isRealNav = el.tagName === "A" && href &&
                !href.startsWith("#") && !/^javascript:/i.test(href);
            if (isRealNav && kind !== "tab") return;           // real links go through the queue
            if (type === "submit" || el.disabled) return;

            const toggle = (el.getAttribute("data-toggle") || el.getAttribute("data-bs-toggle") || "");
            // Filters are never opened: skip filter panels and anything labelled "Filter".
            if (el.closest("[class*='filter' i], [id*='filter' i]")) return;
            if (/\bfilters?\b/i.test(label)) return;
            if (kind === "modal" && (
                el.hasAttribute("aria-expanded") ||
                /collapse|dropdown/.test(toggle) ||
                el.closest(".accordion, details")
            )) return;

            if (kind === "tab") {
                const marker = el.getAttribute("data-crawler-tab");
                const activeContainer = el.closest(
                    "li, [role='presentation'], .nav-item"
                );
                const isActiveTab = marker ? marker === "active" :
                    el.getAttribute("aria-selected") === "true" ||
                    (el.getAttribute("aria-current") &&
                        el.getAttribute("aria-current") !== "false") ||
                    /\b(active|selected)\b/i.test(el.className || "") ||
                    /\b(active|selected)\b/i.test(el.parentElement?.className || "") ||
                    /\b(active|selected)\b/i.test(activeContainer?.className || "");
                if (isActiveTab !== onlyActive) return;
            }

            const inChrome = !!el.closest("body > header, [role='banner'], nav, aside, [role='navigation']");
            const tag = el.tagName.toLowerCase();
            out.push({
                index: i,
                label,
                tag,
                inChrome,
                hasModalAttr: /modal/.test(el.getAttribute("data-toggle") || "") ||
                              /modal/.test(el.getAttribute("data-bs-toggle") || "") ||
                              el.getAttribute("aria-haspopup") === "dialog"
            });
        });
        return out;
    }, {
        selector,
        kind,
        onlyActive,
        detectGroups: DETECT_TAB_GROUPS,
        denySource,
        actionSource,
        carouselSelector: CAROUSEL_SELECTOR
    });
}

function isDenied(label, cfg) {
    const l = label.toLowerCase();
    return cfg.denyLabels.some(w => new RegExp(`\\b${w}\\b`, "i").test(l));
}

function looksLikeModalTrigger(c, cfg) {
    if (c.hasModalAttr) return true;
    const l = c.label.toLowerCase();
    return !!l && l.length <= 40 &&
        cfg.modalTriggerKeywords.some(w => new RegExp(`\\b${w}\\b`, "i").test(l));
}

async function readModal(page) {
    return page.evaluate(sel => {
        const clean = s => (s || "").replace(/\s+/g, " ").trim();
        const candidates = Array.from(document.querySelectorAll(sel))
            .filter(element => {
                const style = window.getComputedStyle(element);
                const bounds = element.getBoundingClientRect();
                return style.display !== "none" &&
                    style.visibility !== "hidden" &&
                    Number(style.opacity) !== 0 &&
                    bounds.width > 0 &&
                    bounds.height > 0;
            });
        candidates.sort((left, right) => {
            const leftZ = Number.parseInt(
                window.getComputedStyle(left).zIndex,
                10
            ) || 0;
            const rightZ = Number.parseInt(
                window.getComputedStyle(right).zIndex,
                10
            ) || 0;
            if (leftZ !== rightZ) return rightZ - leftZ;
            if (left === right) return 0;
            return left.compareDocumentPosition(right) &
                Node.DOCUMENT_POSITION_FOLLOWING ? 1 : -1;
        });
        const el = candidates[0];
        if (!el) return null;
        return {
            title: clean(el.querySelector(".modal-title, [class*='title' i], h1, h2, h3, h4, h5")?.innerText),
            text: clean(el.innerText),
            buttons: Array.from(el.querySelectorAll("button, [role='button'], a.btn"))
                .map(b => clean(b.innerText) || b.getAttribute("aria-label") || "")
                .filter(Boolean),
            links: Array.from(el.querySelectorAll("a[href]")).map(a => ({
                text: clean(a.innerText), href: a.href
            })),
            fields: Array.from(el.querySelectorAll("input, textarea, select")).map(f => ({
                tag: f.tagName.toLowerCase(), type: f.type || null, name: f.name || null,
                id: f.id || null, placeholder: f.placeholder || null,
                required: f.required === true,
                label: f.labels ? Array.from(f.labels).map(l => clean(l.innerText)) : []
            }))
        };
    }, OPEN_MODAL_SELECTOR);
}

async function closeModal(page, pageUrl, crawlerConfig) {
    const closeBtn = page.locator(`${OPEN_MODAL_SELECTOR}`).locator(CLOSE_SELECTOR).first();
    if (await closeBtn.count() && await closeBtn.isVisible().catch(() => false)) {
        await closeBtn.click({ timeout: 3000 }).catch(() => {});
    } else {
        await page.keyboard.press("Escape").catch(() => {});
    }
    await page.waitForTimeout(400);
    const stillOpen = await page.locator(OPEN_MODAL_SELECTOR).first()
        .isVisible().catch(() => false);
    if (stillOpen) {
        // Last resort: reload so the next control starts from a clean state.
        await page.goto(pageUrl, {
            waitUntil: crawlerConfig.waitUntil, timeout: crawlerConfig.timeout
        });
        await waitForCrawlPageReady(page, site);
        return false;
    }
    return true;
}

function hashText(text) {
    return crypto.createHash("sha1").update(String(text || "")).digest("hex");
}

async function capture({ page, site, ctx, pageUrl, pageNumber, label, interaction, extra, skipForms }) {
    const pageData = await extractPageData(page, {
        excludeSelectors: ["footer", "[role='contentinfo']"],
        topmostLayerOnly: interaction?.type === "modal"
    });
    // Same visible content as something already saved (e.g. the default tab) → skip.
    const hash = hashText(pageData.pageText);
    if (ctx.seenStates.has(hash)) return null;
    ctx.seenStates.add(hash);
    pageData.captureLabel = `${pageSlug(pageUrl)}-${label}`;
    pageData.pageInfo.url = pageUrl;            // keep the parent URL: one guide page per URL
    pageData.interaction = { ...interaction, parentUrl: pageUrl };
    if (extra) Object.assign(pageData, extra);

    const paths = savePageOutput({
        outputRoot: ctx.outputRoot,
        siteId: site.id,
        pageNumber,
        pageData,
        screenshotsEnabled: ctx.outputConfig.saveScreenshots,
        navigationTracker: site.navigationTracker,
        navigationContext: {
            interaction: {
                ...interaction,
                parentUrl: pageUrl
            }
        }
    });
    if (ctx.outputConfig.saveScreenshots) {
        await saveScreenshot(page, paths.screenshotPath, {
            allowFontFallback: site.id !== "admin"
        });
        // Forms below the fold get an extra shot (not for modals: the page behind is covered).
        if (!skipForms && shouldCaptureFormScreenshots(ctx.outputConfig, site)) {
            await captureFormScreenshots(page, paths.screenshotPath, {
                seen: ctx.seenForms,
                keyPrefix: new URL(pageUrl).pathname,
                allowFontFallback: site.id !== "admin"
            });
        }
    }
    return pageData;
}

async function crawlInteractiveStates({
    page, site, crawlerConfig, outputConfig, outputRoot,
    pageUrl, pageCount, maxPages, seenGlobal, seenForms, basePageText,
    shouldSkipInteraction
}) {
    const cfg = { ...DEFAULTS, ...(crawlerConfig.interactions || {}) };
    DETECT_TAB_GROUPS = cfg.detectTabLikeGroups !== false;
    const result = { pageCount, links: [] };
    if (!cfg.enabled || cfg.excludeSites.includes(site.id)) return result;

    const isDeniedControl = (kind, control) =>
        isDenied(control.label, cfg) ||
        shouldSkipInteraction?.({
            pageUrl,
            kind,
            label: control.label,
            tag: control.tag
        }) === true;

    const denySource = cfg.denyLabels.map(w => `\\b${w}\\b`).join("|");
    const actionSource = [...cfg.modalTriggerKeywords, "edit"].map(w => `\\b${w}\\b`).join("|");
    const ctx = { outputRoot, outputConfig, seenForms: seenForms || new Set(), seenStates: new Set([hashText(basePageText)]) };
    const seenHere = new Set();
    let done = 0;
    const budgetLeft = () =>
        done < cfg.maxPerPage && !(maxPages > 0 && result.pageCount >= maxPages);

    const keyFor = (kind, c) => {
        const path = new URL(pageUrl).pathname;
        // header/nav/aside controls repeat on every page → capture once per site
        if (c.inChrome && kind !== "tab") {
            return `${kind}|${c.tag}|${c.label}`;
        }
        const tabIndex = kind === "tab" ? `|${c.index}` : "";
        return `${path}|${kind}${tabIndex}|${c.tag}|${c.label}`;
    };
    const claim = (kind, c) => {
        const path = new URL(pageUrl).pathname;
        // All "Filter" openers on a page count as one; tabs are unique per path
        // (so ?tab=a and ?tab=b variants of one page never re-crawl the same tab).
        const key = keyFor(kind, c);
        const shared = c.inChrome || kind === "tab";
        if (seenHere.has(key) || (shared && seenGlobal.has(key))) return false;
        seenHere.add(key);
        if (shared) seenGlobal.add(key);
        return true;
    };

    const harvestLinks = async data => {
        for (const l of data.links || []) result.links.push(l);
    };

    const settle = async () => {
        await page.waitForTimeout(cfg.settleMs);
        await waitForCrawlPageReady(page, site);
    };

    // ---------- TABS & ACCORDIONS (re-query every loop; the DOM changes after clicks) ----------
    // The tab that is open by default is already covered by the page capture:
    // mark it as done so it is not clicked again after other tabs change the active state.
    if (cfg.tabs) {
        for (const t of await listCandidates(page, TAB_SELECTOR, "tab", true, denySource, actionSource)) {
            claim("tab", t);
        }
    }

    const stateKinds = [];
    if (cfg.tabs) stateKinds.push(["tab", TAB_SELECTOR]);
    if (cfg.accordions) stateKinds.push(["accordion", ACCORDION_SELECTOR]);

    for (const [kind, selector] of stateKinds) {
        let guard = 0;
        while (budgetLeft() && guard++ < 60) {
            const candidates = await listCandidates(page, selector, kind, false, denySource, actionSource);
            const next = candidates.find(c =>
                c.label && !isDeniedControl(kind, c) && claim(kind, c));
            if (!next) break;

            const control = page.locator(selector).nth(next.index);
            const before = page.url();
            try {
                await control.scrollIntoViewIfNeeded({ timeout: 3000 });
                await control.click({ timeout: 5000 });
            } catch { continue; }

            if (new URL(page.url()).pathname !== new URL(before).pathname) {
                // The "tab" was really navigation. Queue it and go back.
                result.links.push({
                    href: page.url(),
                    text: next.label,
                    navigationType: "tab-navigation",
                    elementType: "tab"
                });
                await page.goto(pageUrl, { waitUntil: crawlerConfig.waitUntil, timeout: crawlerConfig.timeout });
                await waitForCrawlPageReady(page, site);
                continue;
            }
            await settle();

            const data = await capture({
                page, site, ctx, pageUrl, pageNumber: result.pageCount + 1,
                label: `${kind}-${slug(next.label)}`,
                interaction: { type: kind, label: next.label }
            });
            if (!data) continue;       // identical to a state already saved
            harvestLinks(data);
            result.pageCount++; done++;
            console.log(`${site.name}: ${kind} "${next.label}" saved (${result.pageCount}).`);
        }
    }

    // Tabs change the page state; return to the default state before looking for modals.
    if (cfg.modals && cfg.tabs && done > 0) {
        await page.goto(pageUrl, { waitUntil: crawlerConfig.waitUntil, timeout: crawlerConfig.timeout });
        await waitForCrawlPageReady(page, site);
    }

    // ---------- MODALS ----------
    if (cfg.modals) {
        const candidates = (await listCandidates(page, MODAL_TRIGGER_SELECTOR, "modal"))
            .filter(c => c.label && !isDeniedControl("modal", c) && looksLikeModalTrigger(c, cfg));

        for (const c of candidates) {
            if (!budgetLeft()) break;
            if (!claim("modal", c)) continue;

            const control = page.locator(MODAL_TRIGGER_SELECTOR).nth(c.index);
            const before = page.url();
            try {
                await control.scrollIntoViewIfNeeded({ timeout: 3000 });
                await control.click({ timeout: 5000 });
            } catch { continue; }

            if (new URL(page.url()).pathname !== new URL(before).pathname) {
                result.links.push({
                    href: page.url(),
                    text: c.label,
                    navigationType: "button-navigation",
                    elementType: "button"
                });
                await page.goto(pageUrl, { waitUntil: crawlerConfig.waitUntil, timeout: crawlerConfig.timeout });
                await waitForCrawlPageReady(page, site);
                continue;
            }

            const opened = await page.locator(OPEN_MODAL_SELECTOR).first()
                .waitFor({ state: "visible", timeout: 4000 }).then(() => true).catch(() => false);
            if (!opened) continue;               // a plain button that did not open a modal
            await settle();

            const modal = await readModal(page);
            const data = await capture({
                page, site, ctx, pageUrl, pageNumber: result.pageCount + 1,
                label: `modal-${slug(c.label)}`,
                interaction: { type: "modal", label: c.label },
                extra: { modal },
                skipForms: true
            });
            if (data) {
                harvestLinks(data);
                result.pageCount++; done++;
                console.log(`${site.name}: modal "${c.label}" saved (${result.pageCount}).`);
            }

            await closeModal(page, pageUrl, crawlerConfig);
        }
    }

    await page.evaluate(() => {
        document.querySelectorAll("[data-crawler-tab]")
            .forEach(e => e.removeAttribute("data-crawler-tab"));
    }).catch(() => {});

    return result;
}

module.exports = { crawlInteractiveStates };
