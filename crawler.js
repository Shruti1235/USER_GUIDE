require("dotenv").config({
    path: require("path").resolve(__dirname, ".env")
});

const { runCrawler } = require("./crawler/index");

runCrawler(process.argv[2]).catch(error => {
    console.error("Crawler execution failed:", error);
    process.exitCode = 1;
});


