'use strict';
// Monday-only scheduled Marcus List Hunter runner for indy-tax (5 11 * * 1 UTC).
const lib = require('./marcus-list-hunter-lib');
const mod = lib.createScheduledModule('indy-tax');
exports.handler = mod.handler;
exports.runScheduled = mod.runScheduled;
exports.config = mod.config;
module.exports = mod;
