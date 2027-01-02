import { isUint8Array } from "node:util/types";

const maxResponseBytes = 16 * 1024;

// Fetch exposes the decompressed bytes. Count these even when Content-Length
// is absent or describes a much smaller encoded body.
export async function readGoogleJson(
  response: Response,
  signal: AbortSignal,
): Promise<Record<string, unknown>> {
  const reader = response.body?.getReader();
  if (!reader) throw new Error("Missing Google response");
  const cancel = () => {
    // A stalled cancellation must not extend the caller's deadline.
    void reader.cancel().catch(() => undefined);
  };
  signal.addEventListener("abort", cancel, { once: true });
  try {
    if (
      signal.aborted ||
      response.status !== 200 ||
      response.redirected ||
      (!response.headers.has("content-encoding") &&
        Number(response.headers.get("content-length")) > maxResponseBytes)
    )
      throw new Error();

    const decoder = new TextDecoder("utf-8", { fatal: true });
    let bytes = 0;
    let text = "";
    for (;;) {
      const chunk = await reader.read();
      if (signal.aborted) throw new Error();
      if (chunk.done) break;
      const value: unknown = chunk.value;
      if (!isUint8Array(value) || !value.byteLength) throw new Error();
      bytes += value.byteLength;
      if (bytes > maxResponseBytes) throw new Error();
      text += decoder.decode(value, { stream: true });
    }

    const result: unknown = JSON.parse(text + decoder.decode());
    if (!result || typeof result !== "object" || Array.isArray(result))
      throw new Error();
    return result as Record<string, unknown>;
  } catch {
    cancel();
    throw new Error("Invalid Google response");
  } finally {
    signal.removeEventListener("abort", cancel);
    reader.releaseLock();
  }
}

// Internal OAuth calls only. CalendarList.get keeps its office-bound transport.
export async function fetchGoogleJson(
  url: string,
  init: RequestInit & { signal: AbortSignal },
): Promise<Record<string, unknown>> {
  try {
    const { signal, method, headers, body } = init;
    const token =
      url === "https://oauth2.googleapis.com/token" && method === "POST";
    const userInfo =
      url === "https://openidconnect.googleapis.com/v1/userinfo" &&
      method === "GET" &&
      body == null;
    if (signal.aborted || !(token || userInfo)) throw new Error();

    const request = {
      method,
      headers,
      ...(token ? { body } : {}),
      signal,
      redirect: "error",
      cache: "no-store",
      credentials: "omit",
    } as const;
    return await readGoogleJson(await fetch(url, request), signal);
  } catch {
    // Fetch errors can contain request or response details.
    throw new Error("Google request unavailable");
  }
}
