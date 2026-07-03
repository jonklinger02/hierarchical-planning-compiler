#!/usr/bin/env node
"use strict";
/**
 * build-ledger.js — CLI over lib/ledger.js.
 *
 *   node build-ledger.js archive --project-root <dir> --build-id <id> --workspace <dir>
 *   node build-ledger.js latest  --project-root <dir>
 *
 * Prints ok:... / err:... as the last line (HPC status protocol).
 */
const path = require("path");
const ledger = require("./lib/ledger.js");

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith("--")) { args[argv[i].slice(2)] = argv[i + 1]; i++; }
    else args._.push(argv[i]);
  }
  return args;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const cmd = args._[0];
  const projectRoot = path.resolve(args["project-root"] || ".");
  try {
    if (cmd === "archive") {
      if (!args["build-id"] || !args.workspace) {
        console.log("err:usage: archive --project-root <dir> --build-id <id> --workspace <dir>");
        process.exit(1);
      }
      const res = ledger.archiveBuild(projectRoot, args["build-id"], path.resolve(args.workspace));
      console.log(`ok:archived=${res.artifacts.length},dir=${res.dir}`);
    } else if (cmd === "latest") {
      const latest = ledger.latestBuild(projectRoot);
      if (!latest) { console.log("ok:no-builds"); return; }
      console.log(`ok:latest=${latest.build_id},acceptance=${latest.acceptance},archived_at=${latest.archived_at}`);
    } else {
      console.log("err:unknown command (use: archive | latest)");
      process.exit(1);
    }
  } catch (e) {
    console.log(`err:${e.message}`);
    process.exit(1);
  }
}

main();
