'use strict';

const { execFileSync } = require('node:child_process');

// Keep every row, schema entry and receipt for the before/after comparisons.
// The five-language Help seed alone exceeds Node's default 1 MiB pipe limit.
function readSnapshot(command, args) {
    return JSON.parse(execFileSync(command, args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }));
}

module.exports = { readSnapshot };
