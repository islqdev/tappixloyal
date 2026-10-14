"use strict";

const { globSync, isDynamicPattern } = require("tinyglobby");
const { isAbsolute } = require("node:path");

// Only the getRootDirs contract in @next/eslint-plugin-next@16.3.8 is supported.
exports.globSync = function nextRootDirectories(pattern, options) {
  if (typeof pattern !== "string" || !options || options.onlyDirectories !== true ||
      Object.keys(options).length !== 1) {
    throw new TypeError("Unsupported Next lint glob call; review the compatibility adapter");
  }

  const matches = globSync(pattern, {
    onlyDirectories: true,
    expandDirectories: false,
    absolute: isAbsolute(pattern),
  });
  if (!isDynamicPattern(pattern)) return matches.length ? [pattern] : [];
  return matches.map((directory) => {
    const path = directory.endsWith("/") ? directory.slice(0, -1) : directory;
    return pattern.startsWith("./") && !path.startsWith("./") ? `./${path}` : path;
  });
};
