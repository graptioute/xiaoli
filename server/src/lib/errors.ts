export type ErrorCode =
  'bad_request' |
  'validation_error' |
  'unauthorized' |
  'forbidden' |
  'not_found' |
  'conflict' |
  'unprocessable' |
  'too_many_requests' |
  'internal_error'


export class AppError extends Error {
  readonly statusCode: number
  readonly code: ErrorCode
  readonly details?: unknown

  constructor(statusCode: number, code: ErrorCode, message: string, details?: unknown) {
    super(message);
    this.name = 'AppError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

export const Errors = {
  badRequest: (message: string, details?: unknown) => new AppError(400, 'bad_request', message, details),
  unauthorized: (message = 'Authentication required') => new AppError(401, 'unauthorized', message),
  forbidden: (message = 'Forbidden') => new AppError(403, 'forbidden', message),
  notFound: (message = 'Not found') => new AppError(404, 'not_found', message),
  conflict: (message: string) => new AppError(409, 'conflict', message),
  unprocessable: (message: string, details?: unknown) => new AppError(422, 'unprocessable', message, details),
  tooManyRequests: (message = 'Too many requests') => new AppError(429, 'too_many_requests', message),
}
