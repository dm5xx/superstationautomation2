'use strict';
const { HttpError } = require('./Router');

/**
 * AI assistant by copy and paste: POST /api/assistant/brief {mode, dashboardId, wish} -> {text} for any AI chat;
 * POST /api/assistant/answer {text} -> {file}, a checked dashboard file for /api/import (nothing is changed here).
 */
function addAssistantRoutes(r, { assistant }) {
  const body = (ctx) => {
    if (!ctx.body || typeof ctx.body !== 'object') throw new HttpError(400, 'JSON body required');
    return ctx.body;
  };
  r.post('/api/assistant/brief', { perm: 'config.write' }, (ctx) => assistant.brief(body(ctx)));
  r.post('/api/assistant/answer', { perm: 'config.write', maxBody: 4 * 1024 * 1024 }, (ctx) => assistant.read(body(ctx).text));
  return r;
}

module.exports = { addAssistantRoutes };
