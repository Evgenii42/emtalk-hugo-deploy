// Start native WebM progressively. Seeking/retry can own a bounded full Blob
// when a CDN ignores Range. Public manifests always retain canonical URLs.
const MAX_CLIP_BYTES = 25 * 1024 * 1024;
const DOWNLOAD_TIMEOUT_MS = 30000;
const abortError = () =>
  Object.assign(Error("Physical media request was superseded"), {
    name: "AbortError",
  });

export function createPhysicalMediaLoader({
  fetcher = fetch,
  createObjectURL = (blob) => URL.createObjectURL(blob),
  revokeObjectURL = (url) => URL.revokeObjectURL(url),
  maxBytes = MAX_CLIP_BYTES,
  timeoutMs = DOWNLOAD_TIMEOUT_MS,
  progressive = false,
  mediaType = url => url.endsWith('.webm') ? 'video/webm' : 'video/mp4',
  timers = {
    setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
    clearTimeout: (id) => globalThis.clearTimeout(id),
  },
} = {}) {
  let disposed = false,
    wanted = new Set();
  const entries = new Map(),
    retryURLs = new Set();
  function clearDeadline(entry) {
    if (entry.timer !== null) {
      timers.clearTimeout(entry.timer);
      entry.timer = null;
    }
  }
  function cancelTransfer(entry) {
    clearDeadline(entry);
    entry.abort.abort();
    if (entry.reader) {
      try {
        void Promise.resolve(entry.reader.cancel()).catch(() => {});
      } catch {
        /* Abort already reaches native fetch. */
      }
    } else if (entry.response?.body && !entry.response.body.locked) {
      try {
        void Promise.resolve(entry.response.body.cancel?.()).catch(() => {});
      } catch {
        /* Header rejection must not wait for a failing body adapter. */
      }
    }
  }
  function evict(url, entry, reason = abortError()) {
    entry.rejectWait(reason);
    cancelTransfer(entry);
    if (entry.resourceURL) revokeObjectURL(entry.resourceURL);
    entries.delete(url);
  }
  function retain(urls) {
    if (disposed) return;
    const next = new Set(urls.filter(Boolean));
    if (next.size > 2)
      throw Error(
        "Physical media loader can retain only current and next clips",
      );
    wanted = next;
    for (const [url, entry] of entries) if (!wanted.has(url)) evict(url, entry);
    for (const url of retryURLs) if (!wanted.has(url)) retryURLs.delete(url);
  }
  async function readBody(response, entry, url) {
    const signal = entry.abort.signal,
      declared = response.headers?.get("content-length");
    if (declared && Number(declared) > maxBytes)
      throw Error("Physical video exceeds the download limit");
    const type = (response.headers?.get("content-type") || "")
      .split(";")[0]
      .trim()
      .toLowerCase();
    const expectedType = mediaType(url);
    if (![expectedType, "application/octet-stream"].includes(type))
      throw Error("Physical media response has an unsupported video type");
    if (!response.body?.getReader) {
      const blob = await response.blob();
      if (!blob.size || blob.size > maxBytes)
        throw Error("Physical video is empty or exceeds the download limit");
      if (signal.aborted) throw abortError();
      return new Blob([blob], { type: expectedType });
    }
    const reader = response.body.getReader(),
      chunks = [];
    entry.reader = reader;
    let size = 0;
    try {
      while (true) {
        if (signal.aborted) throw abortError();
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > maxBytes) {
          throw Error("Physical video exceeds the download limit");
        }
        chunks.push(value);
      }
    } finally {
      if (entry.reader === reader) entry.reader = null;
      reader.releaseLock();
    }
    if (signal.aborted) throw abortError();
    if (!size) throw Error("Physical video is empty");
    return new Blob(chunks, { type: expectedType });
  }
  function load(url, {seekable = false} = {}) {
    if (disposed || !wanted.has(url)) return Promise.reject(abortError());
    if (entries.has(url)) return entries.get(url).promise;
    // First frames can be decoded directly while the response is still arriving.
    // This CDN can return 200 for Range and expose seekable[0,0]. Fetch a bounded
    // whole-file Blob only when the visitor seeks or requests error recovery.
    if (progressive && url.endsWith(".webm") && !seekable) return Promise.resolve(url);
    const entry = {
      abort: new AbortController(),
      resourceURL: null,
      promise: null,
      reader: null,
      response: null,
      timer: null,
      rejectWait: null,
    };
    entries.set(url, entry);
    // One deadline covers response headers AND the entire body. Racing a
    // separately rejected wait also handles adapters that ignore AbortSignal.
    const interrupted = new Promise((resolve, reject) => {
      entry.rejectWait = reject;
    });
    entry.timer = timers.setTimeout(() => {
      entry.rejectWait(
        Error("Physical video download timed out. Please retry."),
      );
      cancelTransfer(entry);
    }, timeoutMs);
    const work = (async () => {
      const response = await fetcher(url, {
        cache: retryURLs.has(url) ? "reload" : "force-cache",
        signal: entry.abort.signal,
      });
      entry.response = response;
      if (
        disposed ||
        entry.abort.signal.aborted ||
        entries.get(url) !== entry
      ) {
        cancelTransfer(entry);
        throw abortError();
      }
      if (!response.ok)
        throw Error("Physical video request failed: HTTP " + response.status);
      if (response.status === 206 || response.headers?.get("content-range"))
        throw Error("Physical video response must contain the whole clip");
      const blob = await readBody(response, entry, url);
      if (
        disposed ||
        entry.abort.signal.aborted ||
        !wanted.has(url) ||
        entries.get(url) !== entry
      )
        throw abortError();
      entry.resourceURL = createObjectURL(blob);
      return entry.resourceURL;
    })();
    entry.promise = Promise.race([work, interrupted])
      .then((resourceURL) => {
        clearDeadline(entry);
        retryURLs.delete(url);
        return resourceURL;
      })
      .catch((error) => {
        if (entries.get(url) === entry) {
          if (wanted.has(url) && error.name !== "AbortError")
            retryURLs.add(url);
          evict(url, entry, error);
        }
        throw error;
      });
    return entry.promise;
  }
  function dispose() {
    if (disposed) return;
    disposed = true;
    wanted.clear();
    retryURLs.clear();
    for (const [url, entry] of entries) evict(url, entry);
  }
  return { retain, load, dispose, needsSeekable:url=>Boolean(progressive && url?.endsWith(".webm") && !entries.get(url)?.resourceURL) };
}
