#!/usr/bin/env node
// Entry point of the `askfolio` command (docs/07-maintainer-cli.md). The process context (argv,
// environment, working directory, streams) is captured here and nowhere else.
import { processContext } from "./environment.js";
import { run } from "./main.js";

process.exitCode = await run(process.argv.slice(2), processContext());
