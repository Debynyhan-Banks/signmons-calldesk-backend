import { fetchGoogleJson } from "./booknow-google-http";

const token = "https://oauth2.googleapis.com/token";
const userInfo = "https://openidconnect.googleapis.com/v1/userinfo";
const unavailable = new Error("Google request unavailable");

function fixture() {
  const send = jest
    .spyOn(globalThis, "fetch")
    .mockRejectedValue(new Error("unexpected transport"));
  const controller = new AbortController();
  const get = { method: "GET", signal: controller.signal };
  return { send, controller, get };
}

describe("BookNow Google OAuth HTTP", () => {
  afterEach(() => jest.restoreAllMocks());

  it("dispatches each fixed endpoint once with redirects, cache and cookies disabled", async () => {
    const { send, get } = fixture();
    for (const [url, options] of [
      [
        token,
        {
          ...get,
          method: "POST",
          headers: new Headers({
            "content-type": "application/x-www-form-urlencoded",
          }),
          body: "test=sample",
        },
      ],
      [
        userInfo,
        { ...get, headers: new Headers({ authorization: "Bearer sample" }) },
      ],
    ] as const) {
      send.mockResolvedValueOnce(Response.json({ example: true }));
      const request = {
        ...options,
        redirect: "follow",
        cache: "force-cache",
        credentials: "include",
      } as const;
      await expect(fetchGoogleJson(url, request)).resolves.toEqual({
        example: true,
      });
      expect(send).toHaveBeenLastCalledWith(url, {
        ...options,
        redirect: "error",
        cache: "no-store",
        credentials: "omit",
      });
    }
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("rejects unapproved URLs, methods and pre-aborted requests without dispatch", async () => {
    const { send, controller, get } = fixture();
    for (const url of [
      token,
      userInfo + "?fields=*",
      userInfo + "/",
      userInfo.replace("https:", "http:"),
      userInfo.replace(".com", ".com.invalid"),
    ]) {
      await expect(fetchGoogleJson(url, get)).rejects.toThrow(unavailable);
    }
    for (const change of [
      { method: "POST" },
      { method: undefined },
      { body: "unexpected" },
    ])
      await expect(
        fetchGoogleJson(userInfo, { ...get, ...change }),
      ).rejects.toThrow(unavailable);
    controller.abort();
    await expect(fetchGoogleJson(userInfo, get)).rejects.toThrow(unavailable);
    expect(send).not.toHaveBeenCalled();
  });

  it("accepts exactly 16 KiB with a multibyte character split across chunks", async () => {
    const { send, get } = fixture();
    const data = { value: "é" };
    const bytes = Buffer.from(JSON.stringify(data));
    const split = bytes.indexOf("é") + 1;
    const response = new Response(
      new ReadableStream({
        start(stream) {
          stream.enqueue(bytes.subarray(0, split));
          stream.enqueue(bytes.subarray(split));
          stream.enqueue(Buffer.alloc(16 * 1024 - bytes.length, " "));
          stream.close();
        },
      }),
    );
    send.mockResolvedValueOnce(response);
    await expect(fetchGoogleJson(userInfo, get)).resolves.toEqual(data);
    expect(response.body?.locked).toBe(false);
  });

  it("cancels when decoded bytes exceed the limit, regardless of the length header", async () => {
    const { send, get } = fixture();
    for (const headers of [
      new Headers(),
      new Headers({ "content-length": "10" }),
      new Headers({ "content-encoding": "gzip", "content-length": "10" }),
    ]) {
      const cancel = jest.fn();
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(Buffer.alloc(16 * 1024 - 10, " "));
          controller.enqueue(Buffer.from('{"a":"éé"}'));
        },
        cancel,
      });
      send.mockResolvedValueOnce(new Response(stream, { headers }));
      await expect(fetchGoogleJson(userInfo, get)).rejects.toThrow(unavailable);
      expect(cancel).toHaveBeenCalledTimes(1);
      expect(stream.locked).toBe(false);
    }
  });

  it("discards redirected, non-200 and declared oversized replies without waiting for cleanup", async () => {
    const { send, get } = fixture();
    for (const state of ["redirected", "error", "oversized"]) {
      const cancel = jest.fn(() => new Promise<void>(() => {}));
      const response = new Response(new ReadableStream({ cancel }), {
        status: state === "error" ? 401 : 200,
      });
      if (state === "redirected")
        Object.defineProperty(response, "redirected", { value: true });
      if (state === "oversized")
        response.headers.set("content-length", "16385");
      send.mockResolvedValueOnce(response);
      await expect(fetchGoogleJson(userInfo, get)).rejects.toThrow(unavailable);
      expect(cancel).toHaveBeenCalledTimes(1);
    }
    expect(send).toHaveBeenCalledTimes(3);
  });

  it("cancels abandoned streams when the signal aborts before or during a read", async () => {
    for (const beforeRead of [true, false]) {
      const { send, controller, get } = fixture();
      const cancel = jest.fn();
      const response = new Response(new ReadableStream({ cancel }));
      send.mockResolvedValueOnce(response);
      const result = fetchGoogleJson(userInfo, get);
      if (!beforeRead) {
        await Promise.resolve();
        expect(response.body?.locked).toBe(true);
      }
      controller.abort();
      await expect(result).rejects.toThrow(unavailable);
      expect(cancel).toHaveBeenCalledTimes(1);
      expect(response.body?.locked).toBe(false);
    }
  });

  it("withholds transport, decoding and parse details without retry", async () => {
    const { send, get } = fixture();
    const privateError = new Error("private transport details");
    send.mockRejectedValueOnce(privateError);
    await expect(fetchGoogleJson(userInfo, get)).rejects.toThrow(unavailable);
    const invalid = [
      new Response(null),
      new Response("private response details"),
      new Response("null"),
      new Response("[]"),
      new Response(Buffer.from([123, 34, 255, 34, 58, 49, 125])),
      new Response(
        new ReadableStream({
          start(stream) {
            stream.error(privateError);
          },
        }),
      ),
    ];
    for (const response of invalid) {
      send.mockResolvedValueOnce(response);
      await expect(fetchGoogleJson(userInfo, get)).rejects.toThrow(unavailable);
    }
    expect(send).toHaveBeenCalledTimes(1 + invalid.length);
  });
});
