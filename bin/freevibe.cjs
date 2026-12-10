#!/usr/bin/env node
/* global require, module, process, __dirname */
/* eslint-disable @typescript-eslint/no-require-imports -- CommonJS on purpose: see below. */
"use strict";
/*
 * The `freevibe` command. It checks the Node.js version and only then loads the app (dist/cli.js).
 * The app cannot check for itself: it is an ES module whose imports are resolved before any of its
 * code runs, so an old Node.js died with a stack trace (ERR_UNKNOWN_BUILTIN_MODULE on Node 16).
 * This file is plain ES5 CommonJS on purpose, with no imports before the check, so every Node.js can
 * read it. Policy: below 20 stop with a message in English and Spanish; 20 and 21 run with one line on
 * stderr; 22 and newer are silent.
 */

var MIN_MAJOR = 20;
var TESTED_MAJOR = 22;
var INSTALL_LINE = "curl -fsSL https://raw.githubusercontent.com/htsecurity/freevibe/main/install.sh | sh";

function majorOf(version) {
  var major = parseInt(String(version).split(".")[0], 10);
  return isNaN(major) ? 0 : major;
}

/** Spanish when FREEVIBE_LANG or the locale says so, as the app does; English otherwise. */
function speaksSpanish(env) {
  var locale = env.FREEVIBE_LANG || env.LC_ALL || env.LC_MESSAGES || env.LANG || "";
  return /^es([_.@-]|$)/i.test(locale);
}

function stopLines(version, platform) {
  if (platform === "win32") {
    return [
      "freevibe needs Node.js " + TESTED_MAJOR + " or newer. You have " + version + ".",
      "Download the LTS installer from https://nodejs.org, install it, open a new terminal and run this again.",
      "",
      "freevibe necesita Node.js " + TESTED_MAJOR + " o superior. Tienes la " + version + ".",
      "Descarga el instalador LTS de https://nodejs.org, instálalo, abre una terminal nueva y vuelve a ejecutar esto.",
    ];
  }
  return [
    "freevibe needs Node.js " + TESTED_MAJOR + " or newer. You have " + version + ".",
    "The installer gives freevibe its own copy without touching yours. Paste this:",
    "    " + INSTALL_LINE,
    "",
    "freevibe necesita Node.js " + TESTED_MAJOR + " o superior. Tienes la " + version + ".",
    "El instalador le da a freevibe su propia copia sin tocar la tuya. Pega esto:",
    "    " + INSTALL_LINE,
  ];
}

/**
 * What to do on this Node.js: "stop" (too old to load the app), "warn" (runs, but untested) or "ok".
 * Pure, so tests can ask about any version.
 */
function nodeGuard(version, env, platform) {
  var major = majorOf(version);
  if (major < MIN_MAJOR) return { kind: "stop", lines: stopLines(version, platform) };
  if (major < TESTED_MAJOR) {
    return {
      kind: "warn",
      lines: [
        speaksSpanish(env)
          ? "freevibe: está probado con Node.js " + TESTED_MAJOR + " o superior; tienes la " + version + " y puede fallar."
          : "freevibe: it is tested on Node.js " + TESTED_MAJOR + " or newer; you have " + version + " and it may misbehave.",
      ],
    };
  }
  return { kind: "ok", lines: [] };
}

function start() {
  var verdict = nodeGuard(process.versions.node, process.env, process.platform);
  if (verdict.lines.length > 0) process.stderr.write(verdict.lines.join("\n") + "\n");
  if (verdict.kind === "stop") {
    process.exitCode = 1;
    return;
  }
  var cli = require("path").join(__dirname, "..", "dist", "cli.js");
  // The app must see itself as the program that was started: its entry-point check, the background
  // gateway and `doctor` all read process.argv[1].
  process.argv[1] = cli;
  // import() kept out of this file's syntax, so a Node.js too old to parse it still gets the message.
  var load = new Function("href", "return import(href)");
  load(require("url").pathToFileURL(cli).href).catch(function (error) {
    process.stderr.write("freevibe: " + (error && error.message ? error.message : String(error)) + "\n");
    process.exitCode = 1;
  });
}

if (require.main === module) start();

module.exports = { nodeGuard: nodeGuard, INSTALL_LINE: INSTALL_LINE };
