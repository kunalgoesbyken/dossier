export const LIMITS = {
  text: 40000,
  name: 200,
  question: 1000,
  docs: 12,
  batchRows: 25,
  fileBytes: 2 * 1024 * 1024,
  questionMin: 3,
};

const RETRY_WINDOW_MS = 60000;
const DEFAULT_WAIT_S = 5;
const RETRYABLE = new Set([409, 429]);

class ApiError extends Error {
  constructor(status, code, message, retryAfter = 0) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.retryAfter = retryAfter;
  }
}

const readDetail = async (res) => {
  try {
    const body = await res.json();
    return typeof body.detail === "string" ? body.detail : "";
  } catch {
    return "";
  }
};

const requestInit = ({ method, body, signal }) => {
  const isForm = body instanceof FormData;
  const hasBody = body !== undefined && !isForm;
  return {
    method,
    signal,
    headers: hasBody ? { "content-type": "application/json" } : {},
    body: hasBody ? JSON.stringify(body) : body,
  };
};

export const isAbort = (error) => error?.name === "AbortError";

export const api = async (path, { method = "GET", body, signal } = {}) => {
  let res;
  try {
    res = await fetch(path, requestInit({ method, body, signal }));
  } catch (error) {
    if (isAbort(error)) throw error;
    throw new ApiError(0, "network", "The server could not be reached.");
  }
  if (res.ok) return res.json();
  const detail = await readDetail(res);
  throw new ApiError(res.status, String(res.status), detail || res.statusText, Number(res.headers.get("retry-after")) || 0);
};

export const sleep = (ms, signal) =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(new DOMException("Aborted", "AbortError"));
      },
      { once: true }
    );
  });

const countdown = async (seconds, onWait, signal) => {
  for (let left = seconds; left > 0; left -= 1) {
    onWait?.(left);
    await sleep(1000, signal);
  }
};

export const withRetry = async (fn, { onWait, signal } = {}) => {
  const deadline = Date.now() + RETRY_WINDOW_MS;
  for (;;) {
    try {
      return await fn();
    } catch (error) {
      const wait = error.retryAfter || DEFAULT_WAIT_S;
      const retryable = RETRYABLE.has(error.status) && Date.now() + wait * 1000 <= deadline;
      if (!retryable) throw error;
      await countdown(wait, onWait, signal);
    }
  }
};

const examples = new Map();

export const loadExamples = (kind) => {
  if (!examples.has(kind)) {
    examples.set(
      kind,
      api(`/api/examples?kind=${kind}`).catch((error) => {
        examples.delete(kind);
        throw error;
      })
    );
  }
  return examples.get(kind);
};

const FRIENDLY = {
  0: "Could not reach the server. Check your connection and try again.",
  400: "That input was not accepted. Check its length and try again.",
  404: "That was not found.",
  409: "Another document is being read. Try again in a moment.",
  411: "That file could not be sent. Try again.",
  413: "That is too large. Use a smaller file or less text.",
  429: "Too many requests. Try again in a minute.",
  502: "The answer service failed. Try again.",
  504: "The answer took too long. Try again.",
};

export const friendly = (error) => {
  if (error?.status === 422 && error.message) return error.message;
  return FRIENDLY[error?.status] || "Something went wrong. Try again.";
};
