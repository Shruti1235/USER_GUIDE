#!/usr/bin/env node
/**
 * Builds and serves a FAKE sitemap for a site, so the incremental crawl can be tested
 * before the real sitemap exists (client / admin).
 *
 *   node scripts/fake-sitemap.js build client            URLs taken from output/client/**.json
 *   node scripts/fake-sitemap.js list client             show the current fake sitemap
 *   node scripts/fake-sitemap.js bump client /dashboard  set lastmod = now for matching URLs
 *   node scripts/fake-sitemap.js add client <full-url>   add a new URL (lastmod = now)
 *   node scripts/fake-sitemap.js remove client /old-page remove matching URLs
 *   node scripts/fake-sitemap.js serve [port]            serve fake-sitemap/ (default 8099)
 *
 * Then in .env:  CLIENT_SITEMAP_URL=http://localhost:8099/client.xml
 * (the crawler maps every sitemap URL to the real site origin itself).
 */
const fs = require("fs");
const http = require("http");
const path = require("path");

const root = path.resolve(__dirname, "..");
const outputDir = path.join(root, "output");
const fakeDir = path.join(root, "fake-sitemap");
const BASELINE = "2026-01-01T00:00:00.000Z";

function escapeXml(value) {
    return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function listJson(directory) {
    if (!fs.existsSync(directory)) return [];
    const files = [];
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
        const full = path.join(directory, entry.name);
        if (entry.isDirectory()) files.push(...listJson(full));
        else if (entry.name.endsWith(".json")) files.push(full);
    }
    return files;
}

function loadRegistry(site) {
    const file = path.join(fakeDir, `${site}.json`);
    if (!fs.existsSync(file)) {
        throw new Error(`No fake sitemap for "${site}". Run: node scripts/fake-sitemap.js build ${site}`);
    }
    return JSON.parse(fs.readFileSync(file, "utf8"));
}

function save(site, registry) {
    fs.mkdirSync(fakeDir, { recursive: true });
    fs.writeFileSync(path.join(fakeDir, `${site}.json`), JSON.stringify(registry, null, 2));
    const urls = Object.entries(registry)
        .map(([url, lastmod]) =>
            `  <url>\n    <loc>${escapeXml(url)}</loc>\n    <lastmod>${lastmod}</lastmod>\n  </url>`)
        .join("\n");
    fs.writeFileSync(
        path.join(fakeDir, `${site}.xml`),
        `<?xml version="1.0" encoding="UTF-8"?>\n` +
        `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`
    );
}

function matches(url, pattern) {
    return url.toLowerCase().includes(String(pattern).toLowerCase());
}

const [command, site, argument] = process.argv.slice(2);

try {
    if (command === "build") {
        if (!site) throw new Error("Usage: build <site>");
        const registry = {};
        for (const file of listJson(path.join(outputDir, site, "pages"))) {
            let data;
            try {
                data = JSON.parse(fs.readFileSync(file, "utf8"));
            } catch {
                continue;
            }
            const url = data?.interaction?.parentUrl || data?.pageInfo?.url;
            if (!url) continue;
            const clean = url.split("#")[0];
            registry[clean] = BASELINE;
        }
        if (Object.keys(registry).length === 0) {
            throw new Error(
                `No captured pages found in output/${site}/pages. ` +
                `Run "node crawler.js ${site}" once first.`
            );
        }
        save(site, registry);
        console.log(`Built fake sitemap for ${site}: ${Object.keys(registry).length} URLs -> fake-sitemap/${site}.xml`);
    } else if (command === "list") {
        for (const [url, lastmod] of Object.entries(loadRegistry(site))) {
            console.log(`${lastmod}  ${url}`);
        }
    } else if (command === "bump") {
        const registry = loadRegistry(site);
        const now = new Date().toISOString();
        let count = 0;
        for (const url of Object.keys(registry)) {
            if (matches(url, argument)) {
                registry[url] = now;
                count++;
                console.log(`bumped ${url}`);
            }
        }
        if (!count) throw new Error(`No URL contains "${argument}".`);
        save(site, registry);
    } else if (command === "add") {
        const registry = loadRegistry(site);
        new URL(argument);
        registry[argument] = new Date().toISOString();
        save(site, registry);
        console.log(`added ${argument}`);
    } else if (command === "remove") {
        const registry = loadRegistry(site);
        let count = 0;
        for (const url of Object.keys(registry)) {
            if (matches(url, argument)) {
                delete registry[url];
                count++;
                console.log(`removed ${url}`);
            }
        }
        if (!count) throw new Error(`No URL contains "${argument}".`);
        save(site, registry);
    } else if (command === "serve") {
        const port = Number(site) || 8099;
        fs.mkdirSync(fakeDir, { recursive: true });
        http.createServer((request, response) => {
            const name = path.basename(new URL(request.url, "http://x").pathname);
            const file = path.join(fakeDir, name);
            if (!name.endsWith(".xml") || !fs.existsSync(file)) {
                response.writeHead(404);
                return response.end("not found");
            }
            response.writeHead(200, { "Content-Type": "application/xml" });
            response.end(fs.readFileSync(file));
        }).listen(port, () => {
            console.log(`Serving fake-sitemap/ on http://localhost:${port}/  (Ctrl+C to stop)`);
        });
    } else {
        console.log("Commands: build <site> | list <site> | bump <site> <text> | add <site> <url> | remove <site> <text> | serve [port]");
        process.exitCode = 1;
    }
} catch (error) {
    console.error(error.message);
    process.exitCode = 1;
}
