require("dotenv").config({
    path: require("path").resolve(__dirname, ".env")
});

const { parseCliArgs } = require("./crawler/cli");
const { runCrawler } = require("./crawler/index");

const cliOptions = parseCliArgs(process.argv.slice(2));

runCrawler(cliOptions).catch(error => {
    console.error("Crawler execution failed:", error);
    process.exitCode = 1;
});