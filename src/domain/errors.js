export class AppError extends Error {
  constructor(code, message, status = 400, details = undefined) {
    super(message);
    this.name = "AppError";
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

export function assert(condition, code, message, details) {
  if (!condition) throw new AppError(code, message, 400, details);
}
