'use strict';
// Monday-only scheduled Marcus List Hunter runner for indy-code (0 11 * * 1 UTC).
const lib = require('./marcus-list-hunter-lib');
const mod = lib.createScheduledModule('indy-code');
exports.handler = mod.handler;
exports.runScheduled = mod.runScheduled;
exports.config = mod.config;
module.exports = mod;
