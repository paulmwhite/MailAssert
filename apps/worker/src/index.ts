import { errorResponse } from "#src/errors.ts";

export default {
  fetch(): Response {
    return errorResponse(404, "not_found", "No route matches this request.");
  },
  email(): void {},
  scheduled(): void {},
} satisfies ExportedHandler<Env>;
