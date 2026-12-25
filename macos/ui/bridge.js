// Messages between this page and Immich.app (WKWebView), which answers some itself and passes the rest to the engine.
const waiting = new Map();
const listeners = new Map();
let lastId = 0;

const receive = (data) => {
  if (data.event) {
    for (const listener of listeners.get(data.event) ?? []) {
      listener(data.data);
    }
    return;
  }
  const settle = waiting.get(data.id);
  waiting.delete(data.id);
  settle?.(data);
};

// Called by WKWebView via evaluateJavaScript when the native Swift host sends a reply or event.
window.__immichReceive = receive;

if (window.previewHost) {
  window.previewHost.addEventListener('message', ({ data }) => receive(data));
}

const post = (message) => {
  if (window.webkit?.messageHandlers?.immich) {
    window.webkit.messageHandlers.immich.postMessage(message);
    return;
  }
  if (window.previewHost) {
    window.previewHost.postMessage(message);
    return;
  }
  throw new Error('Immich macOS host bridge is not available.');
};

export const call = (method, params = {}) =>
  new Promise((resolve, reject) => {
    const id = ++lastId;
    waiting.set(id, ({ result, error, code }) =>
      error ? reject(Object.assign(new Error(error), { code })) : resolve(result),
    );
    post({ id, method, params });
  });

/** Listens until the signal aborts, which happens when the page that asked is replaced. */
export const on = (event, listener, signal) => {
  const all = listeners.get(event) ?? new Set();
  listeners.set(event, all.add(listener));
  signal?.addEventListener('abort', () => all.delete(listener));
};
