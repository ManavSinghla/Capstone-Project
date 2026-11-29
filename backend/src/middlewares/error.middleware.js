/**
 * error.middleware.js — Centralised Express error handler
 *
 * Must be registered LAST in Express (after all routes).
 * Ensures no stack traces, internal file paths, or DB details leak to API consumers.
 */

export function errorHandler(err, req, res, next) { // eslint-disable-line no-unused-vars
  let status = err.statusCode ?? err.status ?? 500;
  let message = err.message;

  // Handle Multer upload errors cleanly with appropriate 4xx status codes
  if (err.name === 'MulterError') {
    if (err.code === 'LIMIT_FILE_SIZE') {
      status = 413;
      message = 'Uploaded image exceeds the maximum allowed file size limit.';
    } else {
      status = 400;
      message = `File upload error: ${err.message}`;
    }
  } else if (err.type === 'entity.parse.failed' || (err instanceof SyntaxError && status === 400)) {
    status = 400;
    message = 'Malformed JSON in request body.';
  }

  if (process.env.NODE_ENV !== 'production') {
    console.error(`[ERROR] ${req.method} ${req.path} -> ${status}:`, err.message);
  } else if (status >= 500) {
    console.error(`[ERROR] ${req.method} ${req.path} -> ${status}:`, err.message);
  }

  // Never expose raw 5xx error messages or stack traces in production.
  const safeMessage =
    status < 500
      ? message
      : 'An unexpected server error occurred. Please try again later.';

  res.status(status).json({ success: false, error: safeMessage });
}
