/** Error codes from the `Error` schema in `openapi.yaml`. */
export type ErrorCode =
  | "invalid_request"
  | "unauthorized"
  | "not_found"
  | "inbox_expired"
  | "quota_exceeded"
  | "daily_limit_reached";

/**
 * Builds a JSON error response in the shape defined by the OpenAPI `Error` schema.
 *
 * @param status HTTP status code.
 * @param code Machine-readable error code.
 * @param message Human-readable description, safe to show in CI logs.
 * @param details Extra fields for the error object, such as `expiredAt` or `resetAt`.
 * @returns A `Response` with an `application/json` body.
 */
export function errorResponse(
  status: number,
  code: ErrorCode,
  message: string,
  details: Record<string, string | number> = {},
): Response {
  return Response.json({ error: { code, message, ...details } }, { status });
}
