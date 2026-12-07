// Managed rules the tester can evaluate: Azure Default Rule Set 2.1 (OWASP CRS 3.3 based) rule ids with simplified
// detection patterns. Azure does not publish its regular expressions, so these approximate the CRS originals; a
// match here is a strong hint, not proof. Rules that need state, files or client data are not listed.

export type Severity = "CRITICAL" | "ERROR" | "WARNING" | "NOTICE";
export const SCORE: Record<Severity, number> = { CRITICAL: 5, ERROR: 4, WARNING: 3, NOTICE: 2 };
export const THRESHOLD = 5;

// What a rule looks at: arguments (query, form and JSON values), their names, cookies, headers, the URI.
export type Target = "ARGS" | "ARGS_NAMES" | "COOKIES" | "COOKIE_NAMES" | "HEADERS" | "UA_REFERER" | "URI" | "FILENAME" | "BODY";
// utf8Bytes: ModSecurity matches bytes, so a rule written for ¼ also hits the second byte of "ü" (C3 BC).
export type Transform = "urlDecode" | "htmlDecode" | "cmdLine" | "compress" | "removeNulls" | "utf8Bytes";

export type RequestFacts = {
  method: string;
  host: string;
  path: string;
  headers: Map<string, string>; // lower-cased names
  contentType: string;
  body: string;
  bodyParseError: boolean;
};

export type Signature = {
  id: string;
  group: string;
  message: string;
  severity: Severity;
  targets?: Target[];
  pattern?: RegExp;
  transforms?: Transform[];
  /** For rules that compare a value with the request itself (e.g. its host) instead of a fixed pattern. */
  testValue?: (value: string, request: RequestFacts) => { index: number; text: string } | null;
  /** Whole-request checks; return what is wrong ("" for nothing) and the field it is about. */
  check?: (request: RequestFacts) => { field: string; value: string } | null;
};

const ATTACK: Target[] = ["ARGS", "ARGS_NAMES", "COOKIES", "COOKIE_NAMES"];
const XSS: Target[] = [...ATTACK, "UA_REFERER"];
const PATH: Target[] = ["URI", "ARGS", "HEADERS", "COOKIES"];

const UNIX_COMMANDS =
  "ls|cat|more|less|head|tail|id|whoami|uname|pwd|wget|curl|nc|ncat|netcat|bash|sh|zsh|ksh|csh|python[23]?|perl|ruby|php|chmod|chown|chgrp|rm|mv|cp|touch|echo|printf|env|export|ps|kill|pkill|killall|nohup|crontab|passwd|sudo|su|ifconfig|ip|netstat|ping|nslookup|dig|host|telnet|ssh|scp|ftp|tftp|base64|xxd|od|awk|gawk|sed|grep|egrep|find|locate|xargs|tar|gzip|gunzip|zip|unzip|mkfifo|mknod|sleep|time|timeout|useradd|usermod|groupadd|history|sort|uniq|wc|nmap|socat|dd|tee|tr|cut|diff|file|stat|df|du|mount|umount|lsof|strace|systemctl|service|chattr|shutdown|reboot|halt";
const WINDOWS_COMMANDS =
  "systeminfo|system|schtasks|shutdown|start|net|netstat|netsh|nslookup|nbtstat|tasklist|taskkill|type|tracert|cmd|certutil|calc|cscript|wscript|powershell|ping|whoami|wmic|reg|regedit|ipconfig|dir|del|copy|move|attrib|icacls|cacls|bitsadmin|ftp|regsvr32|rundll32|mshta|msiexec|findstr|sc|at|xcopy|robocopy|vssadmin|bcdedit|diskpart|format";

export const SIGNATURES: Signature[] = [
  // General
  {
    id: "200002",
    group: "General",
    message: "Failed to parse request body",
    severity: "CRITICAL",
    check: (request) => (request.bodyParseError ? { field: "REQBODY_ERROR", value: request.contentType } : null)
  },
  // METHOD-ENFORCEMENT
  {
    id: "911100",
    group: "METHOD-ENFORCEMENT",
    message: "Method is not allowed by policy",
    severity: "CRITICAL",
    check: (request) => (/^(GET|HEAD|POST|OPTIONS|PUT|PATCH|DELETE)$/.test(request.method) ? null : { field: "REQUEST_METHOD", value: request.method })
  },
  // PROTOCOL-ENFORCEMENT
  {
    id: "920160",
    group: "PROTOCOL-ENFORCEMENT",
    message: "Content-Length HTTP header is not numeric",
    severity: "CRITICAL",
    check: (request) => {
      const length = request.headers.get("content-length");
      return length !== undefined && !/^\d+$/.test(length) ? { field: "REQUEST_HEADERS:Content-Length", value: length } : null;
    }
  },
  {
    id: "920170",
    group: "PROTOCOL-ENFORCEMENT",
    message: "GET or HEAD request with body content",
    severity: "CRITICAL",
    check: (request) => (/^(GET|HEAD)$/.test(request.method) && request.body.length > 0 ? { field: "REQUEST_BODY", value: `${request.body.length} bytes` } : null)
  },
  {
    id: "920271",
    group: "PROTOCOL-ENFORCEMENT",
    message: "Invalid character in request (non printable characters)",
    severity: "CRITICAL",
    targets: ["ARGS", "ARGS_NAMES", "HEADERS", "URI"],
    transforms: ["utf8Bytes"],
    pattern: /[\x01-\x08\x0b\x0c\x0e-\x1f\x7f]/
  },
  { id: "920230", group: "PROTOCOL-ENFORCEMENT", message: "Multiple URL encoding detected", severity: "WARNING", targets: ["ARGS"], pattern: /%25[0-9a-f]{2}|%%[0-9a-f]{2}/i },
  { id: "920260", group: "PROTOCOL-ENFORCEMENT", message: "Unicode full/half width abuse attack attempt", severity: "WARNING", targets: ["URI"], pattern: /%u[fF]{2}[0-9a-fA-F]{2}/ },
  { id: "920270", group: "PROTOCOL-ENFORCEMENT", message: "Invalid character in request (null character)", severity: "ERROR", targets: ["ARGS", "ARGS_NAMES", "HEADERS", "URI"], pattern: /\x00/ },
  {
    id: "920280",
    group: "PROTOCOL-ENFORCEMENT",
    message: "Request missing a Host header",
    severity: "WARNING",
    check: (request) => (request.host ? null : { field: "REQUEST_HEADERS:Host", value: "(missing)" })
  },
  {
    id: "920310",
    group: "PROTOCOL-ENFORCEMENT",
    message: "Request has an empty Accept header",
    severity: "NOTICE",
    check: (request) => (request.headers.get("accept") === "" ? { field: "REQUEST_HEADERS:Accept", value: "(empty)" } : null)
  },
  {
    id: "920330",
    group: "PROTOCOL-ENFORCEMENT",
    message: "Empty User Agent header",
    severity: "NOTICE",
    check: (request) => (request.headers.get("user-agent") === "" ? { field: "REQUEST_HEADERS:User-Agent", value: "(empty)" } : null)
  },
  {
    id: "920340",
    group: "PROTOCOL-ENFORCEMENT",
    message: "Request containing content, but missing Content-Type header",
    severity: "NOTICE",
    check: (request) => (request.body.length > 0 && !request.contentType ? { field: "REQUEST_HEADERS:Content-Type", value: "(missing)" } : null)
  },
  {
    id: "920350",
    group: "PROTOCOL-ENFORCEMENT",
    message: "Host header is a numeric IP address",
    severity: "WARNING",
    check: (request) => (/^[\d.:]+$/.test(request.host) ? { field: "REQUEST_HEADERS:Host", value: request.host } : null)
  },
  {
    id: "920420",
    group: "PROTOCOL-ENFORCEMENT",
    message: "Request content type is not allowed by policy",
    severity: "CRITICAL",
    check: (request) => {
      const type = request.contentType.split(";")[0]!.trim().toLowerCase();
      const allowed =
        /^(application\/x-www-form-urlencoded|multipart\/form-data|multipart\/related|text\/xml|application\/xml|application\/soap\+xml|application\/x-amf|application\/json|application\/[\w.+-]*\+json|application\/octet-stream|application\/csp-report|application\/xss-auditor-report|text\/plain)$/;
      return type && request.body.length > 0 && !allowed.test(type) ? { field: "REQUEST_HEADERS:Content-Type", value: type } : null;
    }
  },
  {
    id: "920440",
    group: "PROTOCOL-ENFORCEMENT",
    message: "URL file extension is restricted by policy",
    severity: "CRITICAL",
    targets: ["FILENAME"],
    pattern:
      /\.(?:asa|asax|ascx|axd|backup|bak|bat|cdx|cer|cfg|cmd|com|config|conf|cs|csproj|csr|dat|db|dbf|dll|dos|htr|htw|ida|idc|idq|inc|ini|key|licx|lnk|log|mdb|old|pass|pdb|pol|printer|pwd|rdb|resources|resx|sql|swp|sys|vb|vbs|vbproj|vsdisco|webinfo|xsd|xsx)$/i
  },
  {
    id: "920450",
    group: "PROTOCOL-ENFORCEMENT",
    message: "HTTP header is restricted by policy",
    severity: "CRITICAL",
    check: (request) => {
      const restricted = [...request.headers.keys()].find((name) => /^(proxy|lock-token|content-range|if)$/.test(name));
      return restricted ? { field: `REQUEST_HEADERS:${restricted}`, value: request.headers.get(restricted) ?? "" } : null;
    }
  },
  {
    id: "920480",
    group: "PROTOCOL-ENFORCEMENT",
    message: "Request content type charset is not allowed by policy",
    severity: "CRITICAL",
    check: (request) => {
      const charset = /charset\s*=\s*["']?([\w-]+)/i.exec(request.contentType)?.[1];
      return charset && !/^(utf-8|iso-8859-1|iso-8859-15|windows-1252)$/i.test(charset) ? { field: "REQUEST_HEADERS:Content-Type", value: charset } : null;
    }
  },
  // PROTOCOL-ATTACK
  {
    id: "921110",
    group: "PROTOCOL-ATTACK",
    message: "HTTP request smuggling attack",
    severity: "CRITICAL",
    targets: ["ARGS", "ARGS_NAMES", "COOKIES"],
    pattern: /(?:get|post|head|options|connect|put|delete|trace|track|patch|propfind|propatch|mkcol|copy|move|lock|unlock)\s+[^\s]+\s+http\/\d/i
  },
  {
    id: "921120",
    group: "PROTOCOL-ATTACK",
    message: "HTTP response splitting attack",
    severity: "CRITICAL",
    targets: ["ARGS", "ARGS_NAMES", "COOKIES"],
    pattern: /[\r\n]\W*?(?:content-(?:type|length)|set-cookie|location):\s*\w/i
  },
  { id: "921130", group: "PROTOCOL-ATTACK", message: "HTTP response splitting attack", severity: "CRITICAL", targets: ["ARGS", "ARGS_NAMES", "COOKIES"], pattern: /(?:\bhttp\/1(?:\.\d)?[\r\n]|<(?:html|meta)\b)/i },
  { id: "921140", group: "PROTOCOL-ATTACK", message: "HTTP header injection attack via headers", severity: "CRITICAL", targets: ["HEADERS"], pattern: /[\r\n]/ },
  { id: "921150", group: "PROTOCOL-ATTACK", message: "HTTP header injection attack via payload (CR/LF detected)", severity: "CRITICAL", targets: ["ARGS_NAMES"], pattern: /[\r\n]/ },
  {
    id: "921160",
    group: "PROTOCOL-ATTACK",
    message: "HTTP header injection attack via payload (CR/LF and header-name detected)",
    severity: "CRITICAL",
    targets: ["ARGS", "ARGS_NAMES"],
    pattern: /[\r\n]+(?:\s|location|refresh|(?:set-)?cookie|(?:x-)?(?:forwarded-(?:for|host|server)|host|via|remote-ip|remote-addr|originating-ip))\s*:/i
  },
  // LFI
  {
    id: "930100",
    group: "LFI",
    message: "Path traversal attack (/../) encoded",
    severity: "CRITICAL",
    targets: PATH,
    pattern: /(?:%2e|%c0%ae|%252e|0x2e)(?:%2e|\.|%c0%ae|%252e|0x2e)(?:%2f|%5c|%c0%af|%252f|%255c|\/|\\)|\.(?:%2e|%c0%ae)(?:%2f|%5c|\/|\\)|\.\.(?:%2f|%5c|%c0%af|%252f|%255c)/i
  },
  { id: "930110", group: "LFI", message: "Path traversal attack (/../)", severity: "CRITICAL", targets: PATH, transforms: ["urlDecode"], pattern: /(?:^|[\\/])\.{2,3}[\\/]|[\\/]\.{2,3}(?:[\\/]|$)/ },
  {
    id: "930120",
    group: "LFI",
    message: "OS file access attempt",
    severity: "CRITICAL",
    targets: ATTACK,
    transforms: ["urlDecode", "removeNulls"],
    pattern:
      /(?:\/etc\/(?:passwd|shadow|group|hosts|issue|motd|crontab|sudoers|hostname|resolv\.conf|ssh\/)|\/proc\/(?:self|\d+)\/(?:environ|cmdline|fd|maps|status)|\bboot\.ini\b|\bwin\.ini\b|\bsystem\.ini\b|\.htaccess\b|\.htpasswd\b|\bweb\.config\b|\.ssh\/(?:id_rsa|authorized_keys)|\.aws\/credentials|\.git\/(?:config|head)|\.env\b|\/windows\/system32\/)/i
  },
  {
    id: "930130",
    group: "LFI",
    message: "Restricted file access attempt",
    severity: "CRITICAL",
    targets: ["FILENAME"],
    pattern: /\/(?:\.git|\.svn|\.hg|\.env|\.htaccess|\.htpasswd|\.ds_store|\.aws|\.ssh|\.npmrc|\.dockerenv|web\.config)(?:\/|$)/i
  },
  // RFI
  { id: "931100", group: "RFI", message: "Possible remote file inclusion (RFI) attack: URL parameter using IP address", severity: "CRITICAL", targets: ["ARGS"], pattern: /^(?:file|ftps?|https?):\/\/(?:\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})/i },
  {
    id: "931110",
    group: "RFI",
    message: "Possible remote file inclusion (RFI) attack: common RFI vulnerable parameter name used with URL payload",
    severity: "CRITICAL",
    targets: ["ARGS"],
    pattern: /(?:\binclude\s*\([^)]*|mosConfig_absolute_path|_CONF\[path\]|_SERVER\[DOCUMENT_ROOT\]|GALLERY_BASEDIR|path\[docroot\]|appserv_root|config\[root_dir\])=(?:file|ftps?|https?):\/\//i
  },
  { id: "931120", group: "RFI", message: "Possible remote file inclusion (RFI) attack: URL payload used with trailing question mark character (?)", severity: "CRITICAL", targets: ["ARGS"], pattern: /^(?:file|ftps?|https?):\/\/.*?\?+$/i },
  {
    id: "931130",
    group: "RFI",
    message: "Possible remote file inclusion (RFI) attack: off-domain reference/link",
    severity: "CRITICAL",
    targets: ["ARGS"],
    testValue: (value, request) => {
      const match = /^(?:file|ftps?|https?):\/\/([^/?#:@\s]+)/i.exec(value.trim());
      const host = request.host.toLowerCase().replace(/:\d+$/, "");
      return match && match[1]!.toLowerCase() !== host ? { index: 0, text: match[0] } : null;
    }
  },
  // RCE
  {
    id: "932100",
    group: "RCE",
    message: "Remote Command Execution: Unix command injection",
    severity: "CRITICAL",
    targets: ATTACK,
    transforms: ["cmdLine"],
    pattern: new RegExp(`(?:;|\\{|\\||\\|\\||&|&&|\\n|\\r|\\$\\(|\\$\\(\\(|\`|\\$\\{|<\\(|>\\(|\\(\\s*\\))\\s*(?:[\\w./-]*\\/)?(?:${UNIX_COMMANDS})(?:\\s|<|>|\\||;|&|$)`, "i")
  },
  { id: "932105", group: "RCE", message: "Remote Command Execution: Unix command injection", severity: "CRITICAL", targets: ATTACK, pattern: new RegExp(`(?:\\$\\(|\`)\\s*(?:[\\w./-]*\\/)?(?:${UNIX_COMMANDS})\\b`, "i") },
  {
    id: "932110",
    group: "RCE",
    message: "Remote Command Execution: Windows command injection",
    severity: "CRITICAL",
    targets: ATTACK,
    transforms: ["cmdLine"],
    pattern: new RegExp(`(?:;|\\{|\\||\\|\\||&|&&|\\n|\\r|\`)\\s*[(,@'"\\s]*(?:[\\w'".?]+[\\\\/])?(?:${WINDOWS_COMMANDS})(?:\\.exe)?(?:[\\s,;&|^]|$)`, "i")
  },
  {
    id: "932120",
    group: "RCE",
    message: "Remote Command Execution: Windows PowerShell command found",
    severity: "CRITICAL",
    targets: ATTACK,
    transforms: ["cmdLine"],
    pattern:
      /\b(?:powershell(?:\.exe)?|pwsh|invoke-(?:expression|webrequest|restmethod|command|item|wmimethod|shellcommand)|iex\s*\(|new-object|get-(?:childitem|content|process|wmiobject|itemproperty)|set-(?:content|executionpolicy|itemproperty)|start-(?:process|bitstransfer)|remove-item|downloadstring|downloadfile|frombase64string|-encodedcommand|-enc\s)\b/i
  },
  { id: "932130", group: "RCE", message: "Remote Command Execution: Unix shell expression found", severity: "CRITICAL", targets: ATTACK, pattern: /\$(?:\((?:\(.*\)|.*)\)|\{.*\})|[<>]\(.*\)|\/[0-9A-Z_a-z]*\[!?.+\]/ },
  {
    id: "932140",
    group: "RCE",
    message: "Remote Command Execution: Windows FOR/IF command found",
    severity: "CRITICAL",
    targets: ATTACK,
    pattern: /\b(?:if(?:\/i)?(?:\s+not)?\s+(?:exist|defined|errorlevel|cmdextversion)\b|for(?:\/[dflr])?\s+%+[^\s]+\s+in\s*\(.*\)\s*do)\b/i
  },
  {
    id: "932150",
    group: "RCE",
    message: "Remote Command Execution: direct Unix command execution",
    severity: "CRITICAL",
    targets: ["ARGS", "ARGS_NAMES"],
    transforms: ["cmdLine"],
    pattern: /^\s*(?:\/(?:usr\/)?(?:local\/)?s?bin\/)?(?:bash|sh|zsh|ksh|nc|ncat|netcat|wget|curl|python[23]?|perl|ruby|php|chmod|chown|nohup|telnet|ssh|scp|nmap|socat)\s+[-\w/.:]/i
  },
  {
    id: "932160",
    group: "RCE",
    message: "Remote Command Execution: Unix shell code found",
    severity: "CRITICAL",
    targets: ATTACK,
    transforms: ["urlDecode", "cmdLine"],
    pattern: /(?:\/(?:usr\/)?(?:local\/)?(?:s?bin)\/(?:ba|z|k|c|tc|da)?sh\b|\/bin\/(?:cat|nc|wget|curl|python|perl)\b|\/dev\/(?:tcp|udp)\/)/i
  },
  { id: "932170", group: "RCE", message: "Remote Command Execution: Shellshock (CVE-2014-6271)", severity: "CRITICAL", targets: ["HEADERS", "ARGS"], pattern: /^\(\s*\)\s+\{/ },
  // PHP
  { id: "933100", group: "PHP", message: "PHP injection attack: opening/closing tag found", severity: "CRITICAL", targets: ATTACK, pattern: /<\?(?:php|=)?[\s\n]|\[[\/\\]?php\]|<\?php/i },
  { id: "933120", group: "PHP", message: "PHP injection attack: configuration directive found", severity: "CRITICAL", targets: ATTACK, pattern: /\b(?:allow_url_include|allow_url_fopen|auto_prepend_file|auto_append_file|disable_functions|open_basedir|safe_mode)\s*=/i },
  { id: "933130", group: "PHP", message: "PHP injection attack: variables found", severity: "CRITICAL", targets: ATTACK, pattern: /\$_(?:GET|POST|COOKIE|REQUEST|SERVER|FILES|ENV|SESSION)\b|\$GLOBALS\b|\bphp:\/\/(?:input|filter|memory|stdin)/i },
  {
    id: "933160",
    group: "PHP",
    message: "PHP injection attack: high-risk PHP function call found",
    severity: "CRITICAL",
    targets: ATTACK,
    pattern: /\b(?:eval|assert|system|exec|passthru|shell_exec|popen|proc_open|pcntl_exec|base64_decode|gzinflate|gzuncompress|str_rot13|create_function|call_user_func(?:_array)?|phpinfo|file_get_contents|file_put_contents|fopen|unserialize|include|require)(?:\s|\/\*.*?\*\/)*\(.*\)/i
  },
  { id: "933170", group: "PHP", message: "PHP injection attack: serialized object injection", severity: "CRITICAL", targets: ATTACK, pattern: /[oc]:\d+:".+?":\d+:\{/i },
  { id: "933200", group: "PHP", message: "PHP injection attack: wrapper scheme detected", severity: "CRITICAL", targets: ATTACK, pattern: /\b(?:zlib|glob|phar|ssh2|rar|ogg|expect|zip|data):\/\//i },
  // NODEJS
  {
    id: "934100",
    group: "NODEJS",
    message: "Node.js injection attack",
    severity: "CRITICAL",
    targets: ATTACK,
    pattern: /\b(?:require\s*\(\s*['"`]child_process|child_process\b|process\s*\.\s*(?:mainModule|binding|dlopen)|_\$\$ND_FUNC\$\$_|constructor\s*\.\s*constructor\s*\(|\bspawn(?:Sync)?\s*\(|\bexecSync\s*\()/i
  },
  // XSS
  {
    id: "941100",
    group: "XSS",
    message: "XSS attack detected via libinjection",
    severity: "CRITICAL",
    targets: XSS,
    transforms: ["urlDecode", "htmlDecode", "removeNulls"],
    pattern:
      /<script[\s>\/]|javascript\s*:|vbscript\s*:|<[a-z][\w-]*\b[^>]*?\son[a-z]{3,}\s*=|<(?:img|svg|iframe|object|embed|video|audio|details|math|marquee|isindex|base|link|meta|form|input|body|frameset|applet)\b[^>]*?(?:on\w+|src|href|data|action|formaction)\s*=/i
  },
  { id: "941110", group: "XSS", message: "XSS filter - category 1: script tag vector", severity: "CRITICAL", targets: XSS, transforms: ["urlDecode", "htmlDecode"], pattern: /<script[^>]*>[\s\S]*?/i },
  {
    id: "941120",
    group: "XSS",
    message: "XSS filter - category 2: event handler vector",
    severity: "CRITICAL",
    targets: XSS,
    transforms: ["urlDecode", "htmlDecode"],
    pattern: /[\s"'`;\/0-9=\x0B\x09\x0C,(]on[a-z]{3,25}[\s\x0B\x09\x0C,(]*?=[^=]/i
  },
  { id: "941130", group: "XSS", message: "XSS filter - category 3: attribute vector", severity: "CRITICAL", targets: XSS, transforms: ["urlDecode", "htmlDecode"], pattern: /[\s\S](?:\b(?:x(?:link:href|html|mlns)|data:text\/html|formaction|pattern\b.*?=)|!ENTITY[\s\S]+?SYSTEM|@import|;base64)\b/i },
  { id: "941140", group: "XSS", message: "XSS filter - category 4: JavaScript URI vector", severity: "CRITICAL", targets: XSS, transforms: ["urlDecode", "htmlDecode"], pattern: /url\s*\(\s*['"]?\s*(?:javascript|vbscript)\s*:/i },
  {
    id: "941160",
    group: "XSS",
    message: "NoScript XSS InjectionChecker: HTML injection",
    severity: "CRITICAL",
    targets: XSS,
    transforms: ["urlDecode", "htmlDecode"],
    pattern: /<[^\w<>]*(?:[^<>"'\s]*:)?[^\w<>]*(?:script|form|style|svg|marquee|link|object|embed|applet|param|i?frame|base|body|meta|ima?ge?|video|audio|bindings|set|isindex|animate)[^>\w]|(?:<\w[\s\S]*[\s\/]|['"](?:[\s\S]*[\s\/])?)(?:formaction|style|background|src|lowsrc|ping|on[a-z]{3,})[\s\x08]*?=/i
  },
  {
    id: "941170",
    group: "XSS",
    message: "NoScript XSS InjectionChecker: attribute injection",
    severity: "CRITICAL",
    targets: XSS,
    transforms: ["urlDecode", "htmlDecode"],
    pattern: /(?:\W|^)(?:javascript:[\s\S]*?[=\\(\[.<]|data:(?:[a-z]\w+\/\w[\w+-]+\w)?[;,][\s\S]*?(?:base64|charset=|<[\s\S]*?\w[\s\S]*?>)|@\W*?import\W*?(?:\/\*[\s\S]*?)?(?:["']|url\s*\())/i
  },
  {
    id: "941180",
    group: "XSS",
    message: "Node-Validator deny list keywords",
    severity: "CRITICAL",
    targets: XSS,
    transforms: ["urlDecode", "htmlDecode"],
    pattern: /document\.cookie|document\.write|\.parentnode|\.innerhtml|window\.location|-moz-binding|<!--|-->|<!\[cdata\[/i
  },
  { id: "941190", group: "XSS", message: "XSS using style sheets", severity: "CRITICAL", targets: XSS, transforms: ["urlDecode", "htmlDecode"], pattern: /<style[^>]*>[\s\S]*?(?:@import|expression\s*\(|behavior\s*:|url\s*\()/i },
  { id: "941210", group: "XSS", message: "IE XSS filters: obfuscated JavaScript", severity: "CRITICAL", targets: XSS, transforms: ["urlDecode", "htmlDecode"], pattern: /j[\s\x00]+a[\s\x00]*v[\s\x00]*a[\s\x00]*s[\s\x00]*c[\s\x00]*r[\s\x00]*i[\s\x00]*p[\s\x00]*t[\s\x00]*:/i },
  { id: "941300", group: "XSS", message: "IE XSS filters: object tag", severity: "CRITICAL", targets: XSS, transforms: ["urlDecode", "htmlDecode"], pattern: /<object[\s\S]*?(?:type|codetype|classid|code|data)\s*=/i },
  { id: "941310", group: "XSS", message: "US-ASCII malformed encoding XSS filter - attack detected", severity: "CRITICAL", targets: XSS, transforms: ["utf8Bytes"], pattern: /\xbc[^\xbe>]*[\xbe>]|<[^\xbe]*\xbe/ },
  { id: "941350", group: "XSS", message: "UTF-7 encoding IE XSS", severity: "CRITICAL", targets: XSS, pattern: /\+ADw-.*(?:\+AD4-|>)|<.*\+AD4-/ },
  { id: "941360", group: "XSS", message: "JSFuck / Hieroglyphy obfuscation", severity: "CRITICAL", targets: XSS, pattern: /![!+ ]\[\]/ },
  // SQLI
  {
    id: "942100",
    group: "SQLI",
    message: "SQL injection attack detected via libinjection",
    severity: "CRITICAL",
    targets: ATTACK,
    transforms: ["urlDecode", "compress"],
    pattern:
      /['"`]\s*(?:or|and|\|\||&&)\s+(?:['"`\d(]|\w+\s*(?:=|<|>|like\b))|\bunion\b(?:\s|\/\*.*?\*\/)+(?:all\s+|distinct\s+)?select\b|;\s*(?:drop|truncate|delete|insert|update|alter|create|exec(?:ute)?|shutdown|declare)\s|\b(?:or|and)\s+(\d+)\s*=\s*\1\b|['"`]\s*(?:--|#|\/\*)|\bwaitfor\s+delay\s+['"]/i
  },
  {
    id: "942140",
    group: "SQLI",
    message: "SQL injection attack: common DB names detected",
    severity: "CRITICAL",
    targets: ATTACK,
    pattern: /\b(?:information_schema|mysql\.(?:db|user)|master\.\.sysdatabases|msysaccess(?:objects|storage|xml)|msys(?:aces|objects|queries|relationships)|pg_(?:catalog|toast)|sqlite_(?:temp_)?master|sys\.database_name|sysaux|tempdb|northwind)\b/i
  },
  { id: "942160", group: "SQLI", message: "Detects blind SQLi tests using sleep() or benchmark()", severity: "CRITICAL", targets: ATTACK, pattern: /\b(?:sleep\s*\(\s*\d+\s*\)|benchmark\s*\(.*?,.*?\))/i },
  { id: "942170", group: "SQLI", message: "Detects SQL benchmark and sleep injection attempts including conditional queries", severity: "CRITICAL", targets: ATTACK, pattern: /(?:select|;)\s+(?:benchmark|if|sleep)\s*?\(\s*?\(?\s*?\w+/i },
  {
    id: "942190",
    group: "SQLI",
    message: "Detects MSSQL code execution and information gathering attempts",
    severity: "CRITICAL",
    targets: ATTACK,
    transforms: ["urlDecode", "compress"],
    pattern: /['"`](?:;*?\s*?waitfor\s+(?:time|delay)\s+['"`]|;.*?:\s*?goto)|alter\s*?\w+.*?cha(?:racte)?r\s+set\s+\w+|exec\s*\(\s*@|\bunion\b.{1,100}?\bselect\b|\b(?:exec\s+(?:master\.|xp_)|xp_cmdshell|sp_executesql)\b/i
  },
  { id: "942230", group: "SQLI", message: "Detects conditional SQL injection attempts", severity: "CRITICAL", targets: ATTACK, pattern: /[\s()]case\s+when.*?then|\)\s*?like\s*?\(|select.*?having\s*?[^\s]+\s*?[^\w\s]|if\s?\([\d\w]\s*?[=<>~]/i },
  { id: "942240", group: "SQLI", message: "Detects MySQL charset switch and MSSQL DoS attempts", severity: "CRITICAL", targets: ATTACK, pattern: /alter\s*?\w+.*?char(?:acter)?\s+set\s+\w+|['"`];*?\s*?waitfor\s+(?:time|delay)\s+['"`]|['"`];.*?:\s*?goto/i },
  { id: "942250", group: "SQLI", message: "Detects MATCH AGAINST, MERGE and EXECUTE IMMEDIATE injections", severity: "CRITICAL", targets: ATTACK, pattern: /merge.*?using\s*?\(|execute\s*?immediate\s*?['"`]|match\s*?[\w(),+-]+\s*?against\s*?\(/i },
  { id: "942270", group: "SQLI", message: "Looking for basic SQL injection. Common attack string for mysql, oracle and others", severity: "CRITICAL", targets: ATTACK, pattern: /union.*?select.*?from/i },
  { id: "942280", group: "SQLI", message: "Detects Postgres pg_sleep injection, waitfor delay attacks and database shutdown attempts", severity: "CRITICAL", targets: ATTACK, pattern: /select\s*?pg_sleep|waitfor\s*?delay\s?['"`]+\s?\d|;\s*?shutdown\s*?(?:[#;{]|\/\*|--)/i },
  {
    id: "942290",
    group: "SQLI",
    message: "Finds basic MongoDB SQL injection attempts",
    severity: "CRITICAL",
    targets: ["ARGS", "ARGS_NAMES", "COOKIES", "COOKIE_NAMES"],
    pattern: /(?:\[|(?:^|\.))\$(?:ne|eq|lte?|gte?|n?in|mod|all|size|exists|type|slice|x?or|div|like|between|and|where|regex|elemmatch)\]?(?:$|\.)/i
  },
  { id: "942300", group: "SQLI", message: "Detects MySQL comments, conditions and ch(a)r injections", severity: "CRITICAL", targets: ATTACK, pattern: /\)\s*?when\s*?\d+\s*?then|['"`]\s*?(?:#|--)|\/\*!\s?\d+|\bch(?:a)?r\s*?\(\s*?\d|\bif\s?\(\s*\w+\s*[=<>~]/i },
  { id: "942320", group: "SQLI", message: "Detects MySQL and PostgreSQL stored procedure/function injections", severity: "CRITICAL", targets: ATTACK, pattern: /create\s+function\s.+\sreturns|;\s*?(?:declare|open)\s+[\w-]+|procedure\s+analyse\s*?\(|declare[^\w]+[@#]\s*?\w+|exec\s*?\(\s*?@/i },
  { id: "942330", group: "SQLI", message: "Detects classic SQL injection probings 1/3", severity: "CRITICAL", targets: ATTACK, pattern: /['"`]\s*?(?:x?or|div|like|between|and)\s*?['"`]?\d|\\x(?:23|27|3d)|^.?['"`]$/i },
  { id: "942350", group: "SQLI", message: "Detects MySQL UDF injection and other data/structure manipulation attempts", severity: "CRITICAL", targets: ATTACK, pattern: /create\s+function\s+.+\s+returns|;\s*?(?:alter|(?:(?:cre|trunc|upd)at|renam)e|d(?:e(?:lete|sc)|rop)|(?:inser|selec)t|load)\b\s*?[\[(]?\w{2,}/i },
  {
    id: "942360",
    group: "SQLI",
    message: "Detects concatenated basic SQL injection and SQLLFI attempts",
    severity: "CRITICAL",
    targets: ATTACK,
    pattern: /\b(?:(?:alter|(?:(?:cre|trunc|upd)at|renam)e|de(?:lete|sc)|(?:inser|selec)t|load)\s+(?:char|group_concat|load_file)\b\s*\(?|end\s*?\);)|[\s(]load_file\s*?\(|['"`]\s+regexp\W|[\d'"`]\s+as\b\s*['"`\w]+\s*\bfrom|^[\W\d]+\s*?(?:alter|(?:(?:cre|trunc|upd)at|renam)e|d(?:e(?:lete|sc)|rop)|(?:inser|selec)t|load)\b/i
  },
  { id: "942440", group: "SQLI", message: "SQL comment sequence detected", severity: "CRITICAL", targets: ATTACK, pattern: /\/\*!?|\*\/|[';]--|--[\s\v]|--[^-]*?-|[^&-]#.*?\s|;?\x00/ },
  { id: "942450", group: "SQLI", message: "SQL hex encoding identified", severity: "CRITICAL", targets: ATTACK, pattern: /\b0x[a-f\d]{3,}/i },
  { id: "942500", group: "SQLI", message: "MySQL in-line comment detected", severity: "CRITICAL", targets: ATTACK, pattern: /\/\*[!+](?:[\w\s=_\-()]+)?\*\//i },
  // FIX
  { id: "943100", group: "FIX", message: "Possible session fixation attack: setting cookie values in HTML", severity: "CRITICAL", targets: ["ARGS", "ARGS_NAMES"], pattern: /\.cookie\b.*?;\W*?(?:expires|domain)\W*?=|\bhttp-equiv\W+set-cookie\b/i },
  // JAVA
  { id: "944100", group: "JAVA", message: "Remote Command Execution: Apache Struts, Oracle WebLogic", severity: "CRITICAL", targets: [...ATTACK, "HEADERS"], pattern: /java\.lang\.(?:runtime|processbuilder)/i },
  { id: "944110", group: "JAVA", message: "Detects potential payload execution", severity: "CRITICAL", targets: [...ATTACK, "HEADERS"], pattern: /\b(?:runtime\s*\.\s*getruntime\s*\(\s*\)|processbuilder\s*\(|\.exec\s*\(\s*['"]\/bin)/i },
  {
    id: "944130",
    group: "JAVA",
    message: "Suspicious Java class detected",
    severity: "CRITICAL",
    targets: [...ATTACK, "HEADERS"],
    pattern: /\b(?:com\.opensymphony\.xwork2|com\.sun\.org\.apache|java\.io\.(?:BufferedReader|ByteArrayOutputStream|File(?:OutputStream|Writer|Permission)?|InputStreamReader|ObjectOutputStream|PrintStream)|java\.lang\.(?:Class|Process(?:Builder)?|Runtime|System|reflect)|javax\.script\.ScriptEngineManager|org\.apache\.commons\.collections|org\.apache\.struts|org\.omg\.CORBA|java\.beans\.XMLDecoder)\b/i
  },
  // MS-ThreatIntel
  { id: "99001014", group: "MS-ThreatIntel-CVEs", message: "Attempted Spring4Shell / Log4j JNDI lookup (CVE-2021-44228)", severity: "CRITICAL", targets: [...ATTACK, "HEADERS", "URI"], transforms: ["urlDecode"], pattern: /\$\{(?:[^}]*\$\{[^}]*\}[^}]*|\s*j\s*n\s*d\s*i\s*:)/i },
  { id: "99031001", group: "MS-ThreatIntel-SQLI", message: "SQL injection attack: common injection testing detected (tautology)", severity: "CRITICAL", targets: ATTACK, pattern: /\b(?:or|and)\s+['"]?(\w+)['"]?\s*=\s*['"]?\1['"]?(?:\s|$|--|#|;)/i }
];

export const GROUPS = [...new Set(SIGNATURES.map((signature) => signature.group))];

/** The group a rule id belongs to, for rules the tester has no signature for. */
export function groupOf(ruleId: string) {
  return SIGNATURES.find((signature) => signature.id === ruleId)?.group ?? "";
}
