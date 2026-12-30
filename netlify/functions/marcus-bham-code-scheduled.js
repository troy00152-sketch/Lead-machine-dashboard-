'use strict';
// Monday-only scheduled Marcus List Hunter runner for bham-condemn (15 11 * * 1 UTC).
const lib = require('./marcus-list-hunter-lib');
const mod = lib.createScheduledModule('bham-condemn');
exports.handler = mod.handler;
exports.runScheduled = mod.runScheduled;
exports.config = mod.config;
module.exports = mod;
