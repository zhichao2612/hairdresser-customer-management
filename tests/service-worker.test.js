import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";

const source = readFileSync(new URL("../public/sw.js", import.meta.url), "utf8");

function createWorker(fetch, scope = "https://example.test/") {
  const handlers = {};
  const entries = new Map();
  const put = vi.fn(async (key, response) => {
    entries.set(typeof key === "string" ? key : key.url, response);
  });
  const caches = {
    match: async (key) => entries.get(typeof key === "string" ? key : key.url)?.clone(),
    open: async () => ({ put })
  };
  const self = {
    addEventListener: (name, handler) => { handlers[name] = handler; },
    location: { origin: "https://example.test" },
    registration: { scope }
  };
  runInNewContext(source, { self, caches, fetch, Response, URL, console });

  function request(url, mode = "navigate") {
    let response;
    const lifetime = [];
    handlers.fetch({
      request: { url, mode, method: "GET" },
      respondWith: (promise) => { response = promise; },
      waitUntil: (promise) => lifetime.push(promise)
    });
    return { response, finished: Promise.all(lifetime) };
  }

  return { entries, put, request };
}

describe("service worker offline shell", () => {
  it("does not replace a working offline shell with an HTTP error", async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(new Response("server error", { status: 503 }))
      .mockRejectedValueOnce(new Error("offline"));
    const worker = createWorker(fetch);
    worker.entries.set("/index.html", new Response("working shell"));

    const online = worker.request("https://example.test/");
    expect((await online.response).status).toBe(503);
    await online.finished;
    expect(worker.put).not.toHaveBeenCalled();

    const offline = worker.request("https://example.test/");
    expect(await (await offline.response).text()).toBe("working shell");
    await offline.finished;
  });

  it("keeps successful shell and asset cache writes alive for offline use", async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(new Response("new shell"))
      .mockResolvedValueOnce(new Response("new asset"))
      .mockRejectedValueOnce(new Error("offline"));
    const worker = createWorker(fetch);

    const navigation = worker.request("https://example.test/");
    expect(await (await navigation.response).text()).toBe("new shell");
    await navigation.finished;
    const asset = worker.request("https://example.test/assets/app.js", "no-cors");
    expect(await (await asset.response).text()).toBe("new asset");
    await asset.finished;

    const offline = worker.request("https://example.test/");
    expect(await (await offline.response).text()).toBe("new shell");
    await offline.finished;
    const cachedAsset = worker.request("https://example.test/assets/app.js", "no-cors");
    expect(await (await cachedAsset.response).text()).toBe("new asset");
    await cachedAsset.finished;
    expect(worker.put).toHaveBeenCalledTimes(2);
  });

  it("extends the fetch event until a delayed cache write completes", async () => {
    const worker = createWorker(vi.fn().mockResolvedValue(new Response("shell")));
    let release;
    const blocked = new Promise((resolve) => { release = resolve; });
    worker.put.mockImplementationOnce(async () => { await blocked; });

    const navigation = worker.request("https://example.test/");
    expect(await (await navigation.response).text()).toBe("shell");
    const finished = vi.fn();
    void navigation.finished.then(finished);
    await Promise.resolve();
    expect(finished).not.toHaveBeenCalled();
    release();
    await navigation.finished;
    expect(finished).toHaveBeenCalledOnce();
  });

  it("uses the GitHub Pages project path for the offline shell and assets", async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(new Response("project shell"))
      .mockResolvedValueOnce(new Response("project asset"))
      .mockRejectedValueOnce(new Error("offline"));
    const worker = createWorker(fetch, "https://example.test/hairdresser-customer-management/");

    const navigation = worker.request("https://example.test/hairdresser-customer-management/");
    expect(await (await navigation.response).text()).toBe("project shell");
    await navigation.finished;
    expect(fetch.mock.calls[0][0].url).toBe("https://example.test/hairdresser-customer-management/");
    expect([...worker.entries.keys()]).toContain("/hairdresser-customer-management/index.html");

    const asset = worker.request("https://example.test/hairdresser-customer-management/assets/app.js", "no-cors");
    expect(await (await asset.response).text()).toBe("project asset");
    await asset.finished;
    const offline = worker.request("https://example.test/hairdresser-customer-management/");
    expect(await (await offline.response).text()).toBe("project shell");
    await offline.finished;
  });
});
