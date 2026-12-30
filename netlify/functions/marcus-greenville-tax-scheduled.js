'use strict';
// Monday-only scheduled Marcus List Hunter runner for pitt-tax (10 11 * * 1 UTC).
const lib = require('./marcus-list-hunter-lib');
const mod = lib.createScheduledModule('pitt-tax');
exports.handler = mod.handler;
exports.runScheduled = mod.runScheduled;
exports.config = mod.config;
module.exports = mod;
