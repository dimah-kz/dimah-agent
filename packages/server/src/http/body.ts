import { agentError } from "../error";

/** Default chat body cap. A longer history needs a higher `maxRequestBodySize`. */
export const DEFAULT_MAX_REQUEST_BODY_SIZE = 1_048_576;

export function assertJsonContentType(request: Request): void {
  const header = request.headers.get("content-type");
  const mediaType = header?.split(";")[0]?.trim().toLowerCase();
  if (mediaType !== "application/json") {
    throw agentError(
      "UNSUPPORTED_MEDIA_TYPE",
      "The request body must be application/json.",
    );
  }
}

/**
 * Reads the body and counts bytes. A declared `Content-Length` over the cap
 * fails before the read. A body with no length is counted as it arrives.
 */
export async function readCappedBody(
  request: Request,
  maxSize: number,
): Promise<Uint8Array<ArrayBuffer>> {
  function checkSize(bytes: number) {
    if (bytes > maxSize) {
      throw agentError(
        "REQUEST_TOO_LARGE",
        `The request body is larger than ${maxSize} bytes.`,
      );
    }
  }

  checkSize(Number(request.headers.get("content-length")));
  if (request.body === null) {
    throw agentError("INVALID_BODY", "The request has no body.");
  }
  let size = 0;
  const limited = request.body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        size += chunk.byteLength;
        checkSize(size);
        controller.enqueue(chunk);
      },
    }),
  );
  return new Response(limited).bytes();
}
