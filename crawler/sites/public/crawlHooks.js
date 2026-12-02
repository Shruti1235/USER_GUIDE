const { getDataDetailEndpoint } = require("../../common/urlManager");

function supportsDataDetailSidebar(pageUrl) {
    let parsedUrl;
    try {
        parsedUrl = new URL(pageUrl);
    } catch {
        return false;
    }
    return parsedUrl.hostname === "www.nlproducts.net" &&
        getDataDetailEndpoint(parsedUrl.href) !== null;
}

module.exports = {
    publicCrawlHooks: { supportsDataDetailSidebar }
};
