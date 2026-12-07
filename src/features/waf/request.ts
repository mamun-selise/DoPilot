// The request a WAF test inspects, read from a pasted cURL command (Chrome/Firefox "Copy as cURL", bash or cmd)
// or from the entries of a HAR file.
export type TestRequest = {
  method: string;
  url: string; // a full URL, or a path when the host comes from the page
  headers: [string, string][];
  body: string;
};

const MASK = "***";
const SECRET_HEADERS = new Set(["authorization", "proxy-authorization", "x-api-key", "x-functions-key", "ocp-apim-subscription-key"]);

/** Splits a shell command line into words, for bash quoting ('…', "…", $'…', \ and line continuations) and cmd (^). */
function shellWords(command: string): string[] {
  let text = command.replace(/\^\r?\n/g, "").replace(/\\\r?\n/g, "").trim();
  // Chrome's "Copy as cURL (cmd)" quotes with ^"…^", writes a literal quote as \^" and escapes the rest with ^.
  const cmd = /\^"/.test(text);
  if (cmd) text = text.replace(/\\\^"/g, "\u0001").replace(/\^([\s\S])/g, "$1");
  const words: string[] = [];
  let word = "";
  let started = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i]!;
    if (/\s/.test(char)) {
      if (started) words.push(word);
      word = "";
      started = false;
      continue;
    }
    started = true;
    if (char === "'" && !cmd) {
      const end = text.indexOf("'", i + 1);
      word += text.slice(i + 1, end < 0 ? undefined : end);
      i = end < 0 ? text.length : end;
    } else if (char === "$" && text[i + 1] === "'" && !cmd) {
      i += 2;
      while (i < text.length && text[i] !== "'") {
        if (text[i] === "\\") {
          const next = text[++i] ?? "";
          const simple: Record<string, string> = { n: "\n", r: "\r", t: "\t", "\\": "\\", "'": "'", '"': '"', "0": "\0" };
          if (next === "x" || next === "u") {
            const hex = text.slice(i + 1, i + (next === "x" ? 3 : 5));
            word += String.fromCharCode(parseInt(hex, 16));
            i += hex.length;
          } else word += simple[next] ?? next;
        } else word += text[i];
        i++;
      }
    } else if (char === '"') {
      i++;
      while (i < text.length && text[i] !== '"') {
        if (!cmd && text[i] === "\\" && /["\\$`]/.test(text[i + 1] ?? "")) i++;
        word += text[i] ?? "";
        i++;
      }
    } else if (char === "\\" && !cmd) {
      word += text[++i] ?? "";
    } else word += char;
  }
  if (started) words.push(word);
  return cmd ? words.map((each) => each.replace(/\u0001/g, '"')) : words;
}

/** Reads a cURL command. Throws with a readable message when it is not one. */
export function parseCurl(command: string): TestRequest {
  const words = shellWords(command);
  if (!words.length || !/^curl(\.exe)?$/i.test(words[0]!)) throw new Error("This does not start with curl.");
  let method = "";
  let url = "";
  let getWithData = false;
  const headers: [string, string][] = [];
  const data: string[] = [];
  const form: [string, string][] = [];
  const takesValue = new Set(["-o", "--output", "-m", "--max-time", "--connect-timeout", "-x", "--proxy", "--cacert", "--cert", "--key", "-w", "--write-out", "--retry", "--resolve", "-T", "--upload-file", "-c", "--cookie-jar"]);
  for (let i = 1; i < words.length; i++) {
    const word = words[i]!;
    const [flag, inline] = word.startsWith("--") && word.includes("=") ? [word.slice(0, word.indexOf("=")), word.slice(word.indexOf("=") + 1)] : [word, undefined];
    const value = () => inline ?? words[++i] ?? "";
    switch (flag) {
      case "-X":
      case "--request":
        method = value().toUpperCase();
        break;
      case "-H":
      case "--header": {
        const header = value();
        const colon = header.indexOf(":");
        if (colon > 0) headers.push([header.slice(0, colon).trim(), header.slice(colon + 1).trim()]);
        break;
      }
      case "-b":
      case "--cookie":
        headers.push(["Cookie", value()]);
        break;
      case "-A":
      case "--user-agent":
        headers.push(["User-Agent", value()]);
        break;
      case "-e":
      case "--referer":
        headers.push(["Referer", value()]);
        break;
      case "-u":
      case "--user":
        headers.push(["Authorization", `Basic ${btoa(value())}`]);
        break;
      case "-d":
      case "--data":
      case "--data-raw":
      case "--data-binary":
      case "--data-ascii":
        data.push(value());
        break;
      case "--data-urlencode": {
        const raw = value();
        const eq = raw.indexOf("=");
        data.push(eq < 0 ? encodeURIComponent(raw) : `${raw.slice(0, eq + 1)}${encodeURIComponent(raw.slice(eq + 1))}`);
        break;
      }
      case "--json":
        data.push(value());
        if (!headers.some(([name]) => name.toLowerCase() === "content-type")) headers.push(["Content-Type", "application/json"]);
        if (!headers.some(([name]) => name.toLowerCase() === "accept")) headers.push(["Accept", "application/json"]);
        break;
      case "-F":
      case "--form": {
        const raw = value();
        const eq = raw.indexOf("=");
        if (eq > 0) form.push([raw.slice(0, eq), raw.slice(eq + 1)]);
        break;
      }
      case "-G":
      case "--get":
        getWithData = true;
        break;
      case "-I":
      case "--head":
        method = "HEAD";
        break;
      case "--url":
        url = value();
        break;
      default:
        if (takesValue.has(flag)) {
          if (inline === undefined) i++;
        } else if (!flag.startsWith("-") && !url) url = word;
    }
  }
  if (!url) throw new Error("No URL found in the cURL command.");
  let body = data.join("&");
  if (getWithData && body) {
    url += (url.includes("?") ? "&" : "?") + body;
    body = "";
  }
  if (form.length) {
    const boundary = "----KoraWafTest";
    body = form.map(([name, value]) => `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value.startsWith("@") ? "(file)" : value}\r\n`).join("") + `--${boundary}--\r\n`;
    headers.push(["Content-Type", `multipart/form-data; boundary=${boundary}`]);
  }
  if (body && !headers.some(([name]) => name.toLowerCase() === "content-type")) headers.push(["Content-Type", "application/x-www-form-urlencoded"]);
  return { method: method || (body ? "POST" : "GET"), url, headers, body };
}

type HarEntry = { request?: { method?: string; url?: string; headers?: { name: string; value: string }[]; postData?: { text?: string; mimeType?: string } } };

/** The requests of a HAR file, skipping browser-internal ones (data:, chrome-extension:, HTTP/2 pseudo headers). */
export function parseHar(text: string): TestRequest[] {
  const har = JSON.parse(text) as { log?: { entries?: HarEntry[] } };
  const entries = har.log?.entries;
  if (!Array.isArray(entries)) throw new Error("This is not a HAR file (log.entries is missing).");
  return entries
    .map((entry) => entry.request)
    .filter((request): request is NonNullable<HarEntry["request"]> => Boolean(request?.url && /^https?:/i.test(request.url)))
    .map((request) => {
      const headers = (request.headers ?? []).filter((header) => !header.name.startsWith(":")).map((header): [string, string] => [header.name, header.value]);
      const body = request.postData?.text ?? "";
      if (body && request.postData?.mimeType && !headers.some(([name]) => name.toLowerCase() === "content-type")) headers.push(["Content-Type", request.postData.mimeType]);
      return { method: (request.method ?? "GET").toUpperCase(), url: request.url!, headers, body };
    });
}

export const headersToText = (headers: [string, string][]) => headers.map(([name, value]) => `${name}: ${value}`).join("\n");

export function textToHeaders(text: string): [string, string][] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line): [string, string] => {
      const colon = line.indexOf(":");
      return colon > 0 ? [line.slice(0, colon).trim(), line.slice(colon + 1).trim()] : [line, ""];
    });
}

/** Secrets are kept out of history: authorization-like headers lose their value, cookies keep only their names. */
export function maskRequest(request: TestRequest): TestRequest {
  return {
    ...request,
    headers: request.headers.map(([name, value]): [string, string] => {
      const lower = name.toLowerCase();
      if (SECRET_HEADERS.has(lower)) return [name, value.includes(" ") ? `${value.split(" ")[0]} ${MASK}` : MASK];
      if (lower === "cookie")
        return [name, value.split(";").map((part) => `${part.split("=")[0]!.trim()}=${MASK}`).join("; ")];
      return [name, value];
    })
  };
}
