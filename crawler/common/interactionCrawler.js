// Captures interactive states inside a page WITHOUT creating top-level folders
// in output/<site>/pages/. Any new URLs discovered when clicking tabs, buttons,
// or links inside modals are returned in result.links so crawlerEngine.js can
// queue them and create dedicated top-level folders for real URLs.

const { extractPageData } = require("./dataExtractor");
const { waitForPageReady } = require("./screenshot");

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
    accordions: false,
    modals: true,
    settleMs: 700,
    detectTabLikeGroups: true,
    denyLabels: [
        "delete", "remove", "deactivate", "logout", "log out", "sign out",
        "save", "submit", "confirm", "send", "pay", "purchase", "subscribe",
        "reset", "clear all", "discard", "approve", "reject", "cancel subscription",
        "filter", "filters", "keyword", "restore default", "cancel"
    ],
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

function hasDifferentUrl(beforeUrl, afterUrl) {
    try {
        const before = new URL(beforeUrl);
        const after = new URL(afterUrl);
        return (
            before.origin !== after.origin ||
            before.pathname !== after.pathname ||
            before.search !== after.search
        );
    } catch {
        return beforeUrl !== afterUrl;
    }
}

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
                if (labels.some(l => /\bfilters?\b/i.test(l))) return;
                if (items.some(i => i.target.hasAttribute("aria-expanded") ||
                    /dropdown|collapse|modal/.test(i.target.getAttribute("data-toggle") || i.target.getAttribute("data-bs-toggle") || ""))) return;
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
                    const looks = items.map(i => sig(i.target));
                    if (looks.every(x => x === looks[0]) || group.closest("form")) return;
                    if (actionRe && labels.some(l => actionRe.test(l))) return;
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
            if (el.closest("footer, [role='contentinfo']")) return;
            if (el.closest(".modal.show, [role='dialog'], [aria-modal='true']")) return;
            if (el.closest("[class*='faq' i], [id*='faq' i]")) return;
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
            if (isRealNav && kind !== "tab") return;
            if (type === "submit" || el.disabled) return;

            const toggle = (el.getAttribute("data-toggle") || el.getAttribute("data-bs-toggle") || "");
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

async function closeModal(page, site, pageUrl, crawlerConfig) {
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
        await page.goto(pageUrl, {
            waitUntil: crawlerConfig.waitUntil,
            timeout: crawlerConfig.timeout
        });
        await waitForCrawlPageReady(page, site);
        return false;
    }
    return true;
}

function hashText(text) {
    return crypto.createHash("sha1").update(String(text || "")).digest("hex");
}

// Inspects an in-page state (same URL) purely in memory to harvest any
// newly revealed real URLs without creating a top-level output folder.
async function inspectInPageState({ page, ctx, interaction }) {
    const pageData = await extractPageData(page, {
        excludeSelectors: ["footer", "[role='contentinfo']"],
        topmostLayerOnly: interaction?.type === "modal"
    });
    const hash = hashText(pageData.pageText);
    if (ctx.seenStates.has(hash)) return null;
    ctx.seenStates.add(hash);
    return pageData;
}

async function crawlInteractiveStates({
    page, site, crawlerConfig,
    pageUrl, pageCount, maxPages, seenGlobal, basePageText,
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
    const ctx = { seenStates: new Set([hashText(basePageText)]) };
    const seenHere = new Set();
    let done = 0;
    const budgetLeft = () =>
        done < cfg.maxPerPage && !(maxPages > 0 && result.pageCount >= maxPages);

    const keyFor = (kind, c) => {
        const pathname = new URL(pageUrl).pathname;
        if (c.inChrome && kind !== "tab") {
            return `${kind}|${c.tag}|${c.label}`;
        }
        const tabIndex = kind === "tab" ? `|${c.index}` : "";
        return `${pathname}|${kind}${tabIndex}|${c.tag}|${c.label}`;
    };
    const claim = (kind, c) => {
        const key = keyFor(kind, c);
        const shared = c.inChrome || kind === "tab";
        if (seenHere.has(key) || (shared && seenGlobal.has(key))) return false;
        seenHere.add(key);
        if (shared) seenGlobal.add(key);
        return true;
    };

    const harvestLinks = data => {
        for (const l of data.links || []) result.links.push(l);
    };

    const settle = async () => {
        await page.waitForTimeout(cfg.settleMs);
        await waitForCrawlPageReady(page, site);
    };

    // ---------- TABS & ACCORDIONS ----------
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

            if (hasDifferentUrl(before, page.url())) {
                // Navigated to a different URL -> queue it for its own top-level folder.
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

            // Stayed on the same URL -> harvest any newly revealed URLs without
            // creating a top-level folder in output/<site>/pages/.
            await settle();
            const data = await inspectInPageState({
                page,
                ctx,
                interaction: { type: kind, label: next.label }
            });
            if (!data) continue;
            harvestLinks(data);
            done++;
        }
    }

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

            if (hasDifferentUrl(before, page.url())) {
                // Navigated to a different URL -> queue it for its own top-level folder.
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
            if (!opened) continue;
            await settle();

            // Stayed on the same URL -> harvest links inside the modal without
            // creating a top-level folder in output/<site>/pages/.
            const data = await inspectInPageState({
                page,
                ctx,
                interaction: { type: "modal", label: c.label }
            });
            if (data) {
                harvestLinks(data);
                done++;
            }

            await closeModal(page, site, pageUrl, crawlerConfig);
        }
    }

    await page.evaluate(() => {
        document.querySelectorAll("[data-crawler-tab]")
            .forEach(e => e.removeAttribute("data-crawler-tab"));
    }).catch(() => {});

    return result;
}

module.exports = { crawlInteractiveStates };