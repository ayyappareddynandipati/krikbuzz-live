// Small HTTP helpers shared by all routes.

export class HttpError extends Error {
  constructor(status, code, message, extra) {
    super(message || code);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

export const httpError = (status, code, message, extra) => new HttpError(status, code, message, extra);

/** Validate req.body (or any value) with a zod schema, or throw 400. */
export function parse(schema, value) {
  const r = schema.safeParse(value ?? {});
  if (!r.success) {
    const first = r.error.issues[0];
    const where = first?.path?.join('.') || 'body';
    throw httpError(400, 'invalid_input', `${where}: ${first?.message || 'invalid'}`);
  }
  return r.data;
}

export function errorHandler(err, req, res, _next) {
  if (err instanceof HttpError) {
    return res.status(err.status).json({ error: err.message, code: err.code, ...(err.extra || {}) });
  }
  if (err?.type === 'entity.parse.failed') {
    return res.status(400).json({ error: 'Body must be valid JSON', code: 'invalid_json' });
  }
  if (err?.type === 'entity.too.large') {
    return res.status(413).json({ error: 'Body too large', code: 'too_large' });
  }
  console.error('[error]', req.method, req.originalUrl, err);
  res.status(500).json({ error: 'Internal server error', code: 'internal' });
}
