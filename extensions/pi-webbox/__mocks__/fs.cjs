// Suites opt in with `vi.mock("node:fs")`: the whole volume is in memory, so a
// test run never touches the real config or cache directories.
const { fs } = require("memfs");

module.exports = fs;
