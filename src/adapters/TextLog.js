'use strict';
const fs = require('node:fs');

const MAX_LOG_BYTES = 5 * 1024 * 1024;

/**
 * Keeps a plain text log that is only ever appended to (ssa.log of the desktop app) from growing without end.
 * Called once at the start: a file above `maxBytes` becomes `<file>.1`, replacing the one before, and the log
 * starts again. No file yet, or the move is refused: nothing happens and logging goes on in the same file.
 * @returns {boolean} true when the file was moved
 */
function rotateLog(file, maxBytes = MAX_LOG_BYTES) {
  try {
    if (fs.statSync(file).size <= maxBytes) return false;
    fs.renameSync(file, `${file}.1`);
    return true;
  } catch {
    return false;
  }
}

module.exports = { rotateLog, MAX_LOG_BYTES };
