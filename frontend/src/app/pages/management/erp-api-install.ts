import type { buildErpApiConfig } from "./erp-api-config";

export interface GatewayClientTrust {
  status: "ready" | "unavailable";
  message: string;
  ca_pem?: string;
  client_pem?: string;
  intermediates_pem?: string;
  ca_fingerprint?: string;
}

export interface ErpApiInstallDraft {
  deployment: "host-nginx" | "compose-api";
  role: "combined" | "erp" | "nginx";
  hospitalCode: string;
  trustedProxyCidrs: string;
  erpCaPath: string;
}

type InstallErrors = Partial<Record<keyof ErpApiInstallDraft | "config" | "trust" | "fingerprint" | "transport", string>>;

export function defaultErpApiInstallDraft(): ErpApiInstallDraft {
  return {
    deployment: "host-nginx",
    role: "combined",
    hospitalCode: "",
    trustedProxyCidrs: "",
    erpCaPath: "/etc/erp-api/gateway-client-ca.crt.pem",
  };
}

function absolutePath(value: string): boolean {
  return value.length <= 1024 && /^\/[a-z0-9_.-]+(?:\/[a-z0-9_.-]+)*$/i.test(value)
    && value.split("/").every((part) => part !== "." && part !== "..");
}

function cidrs(value: string): string | null {
  const parts = value.split(",").map((part) => part.trim());
  if (!parts.length || parts.length > 32 || parts.some((part) => !part)) return null;
  for (const part of parts) {
    const fields = part.split("/");
    if (fields.length > 2) return null;
    const ip = fields[0];
    const ipv4 = ip.split(".");
    let bits: number;
    if (/^\d+(?:\.\d+){3}$/.test(ip)) {
      if (ipv4.some((octet) => !/^(0|[1-9]\d{0,2})$/.test(octet) || Number(octet) > 255)) return null;
      bits = 32;
    } else {
      if (!/^[0-9a-f:.]+$/i.test(ip) || !ip.includes(":")) return null;
      try { new URL("http://[" + ip + "]"); }
      catch { return null; }
      bits = 128;
    }
    if (fields.length === 2 && (!/^[1-9]\d{0,2}$/.test(fields[1]) || Number(fields[1]) > bits)) return null;
  }
  return parts.join(",");
}

function certificates(value: string | undefined, maximum: number): boolean {
  if (!value || value.length > 65536) return false;
  const blocks = value.trim().match(/-----BEGIN CERTIFICATE-----\r?\n[A-Za-z0-9+/=\r\n]+-----END CERTIFICATE-----/g);
  return !!blocks && blocks.length <= maximum
    && blocks.join("\n").replace(/\s/g, "") === value.replace(/\s/g, "");
}

function sq(value: string): string {
  return "'" + value.replace(/'/g, "'\\''") + "'";
}

// Every interpolated path is validated before reaching this POSIX-shell template.
// Secrets are created/read on the destination only; none are generated in a browser.
const shellHelpers = [
  "set -eu",
  "umask 077",
  'erp_work=""',
  'erp_publish_tmp=""',
  'erp_tty_state=""',
  'fail() { printf "%s\\n" "$*" >&2; exit 1; }',
  "cleanup() {",
  '  if [ -n "$erp_tty_state" ]; then stty "$erp_tty_state" < /dev/tty 2>/dev/null || :; fi',
  '  if [ -n "$erp_publish_tmp" ]; then rm -f "$erp_publish_tmp"; fi',
  '  if [ -n "$erp_work" ]; then rm -rf "$erp_work"; fi',
  "}",
  "trap cleanup EXIT",
  "trap 'exit 1' HUP INT TERM",
  "for erp_command in openssl mktemp mkdir chmod cat cmp ln rm dirname sed tr wc stat awk sort; do",
  '  command -v "$erp_command" >/dev/null 2>&1 || fail "Missing dependency: $erp_command; install it using the server administration process."',
  "done",
  'erp_work=$(mktemp -d "/tmp/erp-api-install.XXXXXX") || fail "Cannot create temporary directory."',
  'chmod 700 "$erp_work"',
  "check_parent() {",
  '  erp_walk="$1"',
  '  while [ "$erp_walk" != / ]; do',
  '    [ ! -L "$erp_walk" ] || fail "Symlink parent rejected: $erp_walk"',
  '    if [ -e "$erp_walk" ]; then [ -d "$erp_walk" ] || fail "Parent is not a directory: $erp_walk"; fi',
  '    erp_walk=$(dirname "$erp_walk")',
  "  done",
  "}",
  "check_file() {",
  '  check_parent "$(dirname "$1")"',
  '  [ ! -L "$1" ] || fail "Symlink destination rejected: $1"',
  '  if [ -e "$1" ]; then [ -f "$1" ] && [ -r "$1" ] || fail "Destination is not a readable regular file: $1"; fi',
  "}",
  "valid_secret() {",
  '  case "$1" in *[!A-Za-z0-9_-]*|"") fail "Proxy secret must contain 32-4094 ASCII letters, digits, underscores or hyphens."; esac',
  '  erp_secret_length=$(printf "%s" "$1" | wc -c | tr -d " ")',
  '  [ "$erp_secret_length" -ge 32 ] && [ "$erp_secret_length" -le 4094 ] || fail "Proxy secret must contain 32-4094 characters."',
  "}",
  "private_mode() {",
  '  if erp_mode=$(stat -c "%a" "$1" 2>/dev/null); then :; else erp_mode=$(stat -f "%Lp" "$1" 2>/dev/null) || fail "Cannot inspect private permissions."; fi',
  '  [ "$erp_mode" = "$2" ] || fail "Private permissions need review before retry: $1 (expected $2)."',
  "}",
  "read_env_secret() {",
  "  erp_secret=$(sed -n 's/^ERP_API_PROXY_SECRET=//p' \"$erp_env_file\")",
  '  valid_secret "$erp_secret"',
  '  printf "ERP_API_PROXY_SECRET=%s\\n" "$erp_secret" | cmp -s - "$erp_env_file" || fail "Invalid or conflicting proxy.env; preserve the existing files and review them."',
  '  private_mode "$erp_env_file" 600',
  "}",
  "read_conf_secret() {",
  "  erp_conf_secret=$(sed -n 's/^proxy_set_header X-ERP-Proxy-Secret \"\\(.*\\)\";$/\\1/p' \"$erp_secret_file\")",
  '  valid_secret "$erp_conf_secret"',
  "  printf 'proxy_set_header X-ERP-Proxy-Secret \"%s\";\\n' \"$erp_conf_secret\" | cmp -s - \"$erp_secret_file\" || fail \"Invalid proxy-secret.conf; preserve it and review it.\"",
  '  private_mode "$erp_secret_file" 600',
  "}",
  "read_main_secret() {",
  '  erp_main_secret=""',
  '  check_file "$erp_main_env"',
  '  if [ ! -f "$erp_main_env" ]; then return; fi',
  "  erp_main_lines=$(sed -n '/^[[:space:]]*\\(export[[:space:]][[:space:]]*\\)\\{0,1\\}ERP_API_PROXY_SECRET[[:space:]]*=/p' \"$erp_main_env\")",
  '  if [ -z "$erp_main_lines" ]; then return; fi',
  "  erp_main_secret=$(printf '%s\\n' \"$erp_main_lines\" | awk 'NR > 1 { exit 1 } { sub(/^[^=]*=[[:space:]]*/, \"\"); sub(/[[:space:]]+#.*$/, \"\"); sub(/[[:space:]]*$/, \"\"); q=sprintf(\"%c\",39); if ((substr($0,1,1)==\"\\\"\" && substr($0,length($0),1)==\"\\\"\") || (substr($0,1,1)==q && substr($0,length($0),1)==q)) $0=substr($0,2,length($0)-2); print }') || fail \"Duplicate ERP_API_PROXY_SECRET in existing .env; preserve and review it.\"",
  '  if [ -n "$erp_main_secret" ]; then valid_secret "$erp_main_secret"; fi',
  "}",
  "certificate_set() {",
  '  [ "$(wc -c < "$1" | tr -d " ")" -le 131072 ] || fail "CA bundle is too large."',
  "  [ -z \"$(sed -n '/PRIVATE KEY/p' \"$1\")\" ] || fail \"CA file contains private material; preserve it for administrator review.\"",
  '  openssl crl2pkcs7 -nocrl -certfile "$1" -out "$erp_work/canonical.p7b" 2>/dev/null || fail "Invalid CA bundle."',
  '  openssl pkcs7 -in "$erp_work/canonical.p7b" -print_certs -out "$erp_work/canonical.pem" 2>/dev/null || fail "Invalid CA bundle."',
  "  awk '/^-----BEGIN CERTIFICATE-----$/ { data=\"\"; inside=1; next } /^-----END CERTIFICATE-----$/ { print data; inside=0; next } inside { data=data $0 }' \"$erp_work/canonical.pem\" > \"$erp_work/canonical-records\"",
  '  [ -s "$erp_work/canonical-records" ] || fail "CA bundle has no certificates."',
  '  sort "$erp_work/canonical-records" > "$2"',
  "}",
  "ask_secret() {",
  '  command -v stty >/dev/null 2>&1 || fail "Missing dependency: stty."',
  '  erp_tty_state=$(stty -g < /dev/tty 2>/dev/null) || fail "Run this script in an interactive terminal to enter the shared proxy secret."',
  "  stty -echo < /dev/tty",
  '  printf "%s" "Enter the SAME proxy secret used on the other ERP/Nginx server (hidden): " > /dev/tty',
  '  IFS= read -r erp_secret < /dev/tty || fail "Could not read proxy secret."',
  '  stty "$erp_tty_state" < /dev/tty',
  '  erp_tty_state=""',
  '  printf "\\n" > /dev/tty',
  '  valid_secret "$erp_secret"',
  "}",
  "publish() {",
  '  erp_source="$1"; erp_target="$2"; erp_file_mode="$3"',
  '  check_file "$erp_target"',
  '  if [ -e "$erp_target" ]; then',
  '    if [ "$erp_target" = "$erp_ca_file" ]; then',
  '      certificate_set "$erp_target" "$erp_work/publication-ca-set"',
  '      cmp -s "$erp_work/expected-ca-set" "$erp_work/publication-ca-set" || fail "CA changed during publication; preserve it and review before retry."',
  '    else cmp -s "$erp_source" "$erp_target" || fail "Conflicting destination appeared during publication; preserve completed files and review before retry."; fi',
  '    if [ "$erp_file_mode" = 600 ]; then private_mode "$erp_target" 600; fi',
  '    printf "Retained: %s\\n" "$erp_target"; return',
  "  fi",
  '  erp_parent=$(dirname "$erp_target")',
  '  erp_publish_tmp=$(mktemp "$erp_parent/.erp-api-install.XXXXXX") || fail "Cannot stage destination file."',
  '  cat "$erp_source" > "$erp_publish_tmp"',
  '  chmod "$erp_file_mode" "$erp_publish_tmp"',
  '  ln "$erp_publish_tmp" "$erp_target" || fail "Destination appeared or publication failed; retained completed files. Review before retry."',
  '  rm -f "$erp_publish_tmp"; erp_publish_tmp=""',
  '  printf "Created: %s\\n" "$erp_target"',
  "}",
];

export function buildErpApiInstall(
  config: ReturnType<typeof buildErpApiConfig>,
  draft: ErpApiInstallDraft,
  trust: GatewayClientTrust | null,
  fingerprint: string,
) {
  const errors: InstallErrors = {};
  const empty = { errors, script: "", env: "", compose: "", checks: "", target: "" };
  if (Object.keys(config.errors).length || !config.config) errors.config = "แก้ข้อมูล config Nginx ให้ถูกต้องก่อนสร้างคำสั่ง";
  if (!["host-nginx", "compose-api"].includes(draft.deployment)) errors.deployment = "เลือกวิธีติดตั้งที่รองรับ";
  if (!["combined", "erp", "nginx"].includes(draft.role)) errors.role = "เลือกเครื่องที่จะรันคำสั่ง";
  if (draft.deployment === "compose-api" && draft.role !== "combined") errors.role = "Compose api ใช้ ERP และ Nginx ในชุดเดียวกัน";
  const needsERP = draft.role !== "nginx";
  const needsNginx = draft.deployment === "host-nginx" && draft.role !== "erp";
  if (needsERP && !/^\d{5}$/.test(draft.hospitalCode)) errors.hospitalCode = "กรอกรหัสหน่วยงานจริง 5 หลัก";
  const trustedProxyInput = draft.trustedProxyCidrs.trim();
  const trustedCidrs = trustedProxyInput ? cidrs(trustedProxyInput) : "";
  if (needsERP && trustedProxyInput && !trustedCidrs) errors.trustedProxyCidrs = "กรอก IP/CIDR ของ Nginx ที่ PHP เห็นจริง คั่นด้วย comma ไม่ใช้ /0";
  if (needsERP && draft.deployment === "host-nginx" && !absolutePath(draft.erpCaPath)) errors.erpCaPath = "กรอกพาธเต็มของ CA ภายใน ERP container";
  const pin = fingerprint.toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(pin)) errors.fingerprint = "โหลด SPKI ของใบรับรอง Gateway ที่เปิดใช้อยู่ก่อน";
  if (trust?.status !== "ready" || !certificates(trust.ca_pem, 1) || !certificates(trust.client_pem, 1)
    || (trust.intermediates_pem && !certificates(trust.intermediates_pem, 16))
    || !/^[a-f0-9]{64}$/i.test(trust.ca_fingerprint || "")) {
    errors.trust = trust?.status === "unavailable" && trust.message ? trust.message : "ยังไม่มี CA และใบ client ที่ตรวจสอบแล้วของ Gateway ปัจจุบัน";
  }
  if (needsNginx && draft.role === "nginx" && config.values.backendScheme !== "https"
    && !/^(127(?:\.\d{1,3}){3}|\[::1\]|localhost)$/i.test(config.values.backendHost)) {
    errors.transport = "Nginx กับ ERP คนละเครื่องต้องใช้ upstream HTTPS ที่ตรวจ CA/ชื่อ หรือปลายทาง tunnel แบบ loopback";
  }
  if (Object.keys(errors).length) return empty;

  const values = config.values;
  const root = values.rootPath;
  const composeAPI = draft.deployment === "compose-api";
  const caPath = composeAPI ? root + "/secrets/api/ca/gateway-client-ca.crt.pem" : values.caPath;
  const caContainerPath = composeAPI ? "/etc/erp-api/ca/gateway-client-ca.crt.pem" : draft.erpCaPath;
  const secretPath = values.secretPath;
  const privateDir = secretPath.slice(0, secretPath.lastIndexOf("/"));
  const envFile = privateDir + "/proxy.env";
  const candidate = root + "/erp-api.nginx.conf.example";
  const mainEnv = root + "/.env";
  if (!composeAPI && !absolutePath(privateDir)) {
    errors.config = "เลือกโฟลเดอร์ส่วนตัวสำหรับ proxy secret ที่อยู่ใต้พาธเต็ม ไม่ใช้โฟลเดอร์ราก /";
    return empty;
  }
  const outputs = composeAPI ? [caPath] : [caPath, envFile, secretPath, ...(needsNginx ? [candidate] : [])];
  const reserved = [mainEnv, values.certificatePath, values.certificateKeyPath];
  const overlaps = (left: string, right: string) => left === right || left.startsWith(right + "/") || right.startsWith(left + "/");
  if (outputs.some((path, index) => outputs.slice(index + 1).some((other) => overlaps(path, other))
    || reserved.some((other) => overlaps(path, other)))
    || (!composeAPI && [caPath, ...(needsNginx ? [candidate] : [])].some((path) => path === privateDir || path.startsWith(privateDir + "/")))) {
    errors.config = "พาธไฟล์สาธารณะและส่วนตัวต้องแยกกัน และไม่ทับ .env หรือใบรับรอง/กุญแจ HTTPS เดิม";
    return empty;
  }
  const lines = [
    "sh <<'ERP_API_INSTALL'",
    ...shellHelpers,
    "erp_root=" + sq(root),
    "erp_ca_file=" + sq(caPath),
    "erp_env_file=" + sq(envFile),
    "erp_secret_file=" + sq(secretPath),
    "erp_private_dir=" + sq(privateDir),
    "erp_candidate=" + sq(candidate),
    "erp_main_env=" + sq(mainEnv),
    'check_parent "$erp_root"',
    '[ -d "$erp_root" ] && [ -w "$erp_root" ] || fail "Deployment root must already exist and be writable."',
    'check_file "$erp_ca_file"',
    "cat > \"$erp_work/ca.pem\" <<'ERP_GATEWAY_CA'",
    trust!.ca_pem!.trim(),
    "ERP_GATEWAY_CA",
    "cat > \"$erp_work/client.pem\" <<'ERP_GATEWAY_CLIENT'",
    trust!.client_pem!.trim(),
    "ERP_GATEWAY_CLIENT",
    "cat > \"$erp_work/intermediates.pem\" <<'ERP_GATEWAY_INTERMEDIATES'",
    trust!.intermediates_pem?.trim() || "",
    "ERP_GATEWAY_INTERMEDIATES",
    'openssl x509 -in "$erp_work/ca.pem" -outform DER -out "$erp_work/ca.der" 2>/dev/null || fail "Invalid embedded Gateway CA."',
    "erp_ca_digest=$(openssl dgst -sha256 -r \"$erp_work/ca.der\" | sed 's/ .*//' | tr 'A-F' 'a-f')",
    '[ "$erp_ca_digest" = ' + sq(trust!.ca_fingerprint!.toLowerCase()) + ' ] || fail "Gateway CA fingerprint mismatch; reload the guide."',
    'openssl verify -CAfile "$erp_work/ca.pem" "$erp_work/ca.pem" >/dev/null 2>&1 || fail "Gateway CA is invalid or expired."',
    'cat "$erp_work/intermediates.pem" "$erp_work/ca.pem" > "$erp_work/ca-bundle.pem"',
    'openssl verify -purpose sslclient -CAfile "$erp_work/ca-bundle.pem" "$erp_work/client.pem" >/dev/null 2>&1 || fail "Gateway client chain is invalid, expired or has the wrong purpose."',
    'certificate_set "$erp_work/ca-bundle.pem" "$erp_work/expected-ca-set"',
    'openssl x509 -in "$erp_work/client.pem" -pubkey -noout > "$erp_work/public.pem" 2>/dev/null || fail "Cannot read Gateway public key."',
    'openssl pkey -pubin -in "$erp_work/public.pem" -outform DER -out "$erp_work/spki.der" 2>/dev/null || fail "Cannot encode Gateway public key."',
    "erp_pin=$(openssl dgst -sha256 -r \"$erp_work/spki.der\" | sed 's/ .*//' | tr 'A-F' 'a-f')",
    '[ "$erp_pin" = ' + sq(pin) + ' ] || fail "Active Gateway SPKI mismatch; reload the guide."',
    'if [ -e "$erp_ca_file" ]; then',
    '  certificate_set "$erp_ca_file" "$erp_work/existing-ca-set"',
    '  cmp -s "$erp_work/existing-ca-set" "$erp_work/expected-ca-set" || fail "Existing CA conflicts with active Gateway CA bundle; preserved it for review."',
    "fi",
    "read_main_secret",
  ];
  if (composeAPI) {
    lines.push(
      '[ -n "$erp_main_secret" ] || fail "Set ERP_API_PROXY_SECRET in the existing deployment .env before running this script."',
      'printf "%s\\n" "Using the proxy secret already configured in deployment .env; no extra secret files created."',
    );
  } else {
    lines.push(
      'check_file "$erp_env_file"; check_file "$erp_secret_file"',
      'if [ -e "$erp_private_dir" ]; then private_mode "$erp_private_dir" 700; fi',
    );
    if (needsNginx) lines.push(
      'check_file "$erp_candidate"',
      "cat > \"$erp_work/nginx.conf\" <<'ERP_NGINX_CONFIG'",
      config.config.trimEnd(),
      "ERP_NGINX_CONFIG",
      'if [ -e "$erp_candidate" ]; then cmp -s "$erp_work/nginx.conf" "$erp_candidate" || fail "Existing Nginx candidate differs; preserved it. Review before retry."; fi',
    );
    if (draft.role === "combined") lines.push(
      'if [ -e "$erp_env_file" ] || [ -e "$erp_secret_file" ]; then',
      '  [ -f "$erp_env_file" ] && [ -f "$erp_secret_file" ] || fail "Incomplete private pair; preserve existing files and restore their matching counterpart before retry."',
      "  read_env_secret; read_conf_secret",
      '  [ "$erp_secret" = "$erp_conf_secret" ] || fail "Private pair contains conflicting secrets; preserved both files."',
      "else",
      '  if [ -n "$erp_main_secret" ]; then erp_secret=$erp_main_secret; else erp_secret=$(openssl rand -hex 32) || fail "Cannot generate proxy secret."; fi',
      '  valid_secret "$erp_secret"',
      "fi",
    );
    else if (draft.role === "erp") lines.push(
      'if [ -e "$erp_env_file" ]; then',
      "  read_env_secret",
      '  if [ -e "$erp_secret_file" ]; then read_conf_secret; [ "$erp_secret" = "$erp_conf_secret" ] || fail "Conflicting existing private pair."; fi',
      "else",
      '  [ ! -e "$erp_secret_file" ] || fail "Incomplete existing private pair; restore it before retry."',
      '  if [ -n "$erp_main_secret" ]; then erp_secret=$erp_main_secret; else ask_secret; fi',
      "fi",
    );
    else lines.push(
      'if [ -e "$erp_secret_file" ]; then',
      "  read_conf_secret; erp_secret=$erp_conf_secret",
      '  if [ -e "$erp_env_file" ]; then read_env_secret; [ "$erp_secret" = "$erp_conf_secret" ] || fail "Conflicting existing private pair."; fi',
      "else",
      '  [ ! -e "$erp_env_file" ] || fail "Incomplete existing private pair; restore it before retry."',
      '  if [ -n "$erp_main_secret" ]; then erp_secret=$erp_main_secret; else ask_secret; fi',
      "fi",
    );
    lines.push('if [ -n "$erp_main_secret" ]; then [ "$erp_secret" = "$erp_main_secret" ] || fail "Existing .env and private files contain conflicting secrets; preserve both for review."; printf "%s\\n" "Retained the existing .env as proxy-secret configuration owner; do not add proxy.env to env_file."; fi');
    if (needsERP) lines.push('printf "ERP_API_PROXY_SECRET=%s\\n" "$erp_secret" > "$erp_work/proxy.env"');
    if (needsNginx) lines.push("printf 'proxy_set_header X-ERP-Proxy-Secret \"%s\";\\n' \"$erp_secret\" > \"$erp_work/proxy-secret.conf\"");
  }
  lines.push(
    'check_parent "$(dirname "$erp_ca_file")"',
    '(umask 022; mkdir -p -m 755 "$(dirname "$erp_ca_file")") || fail "Cannot create public CA parent."',
    'publish "$erp_work/ca-bundle.pem" "$erp_ca_file" 644',
  );
  if (!composeAPI) {
    lines.push(
      'check_parent "$erp_private_dir"',
      '(umask 077; mkdir -p -m 700 "$erp_private_dir") || fail "Cannot create private directory."',
    );
    if (needsERP) lines.push('publish "$erp_work/proxy.env" "$erp_env_file" 600');
    if (needsNginx) lines.push(
      'publish "$erp_work/proxy-secret.conf" "$erp_secret_file" 600',
      'publish "$erp_work/nginx.conf" "$erp_candidate" 644',
    );
  }
  lines.push(
    'printf "%s\\n" "Prepared local files only. Merge the displayed environment/Compose fragments into the existing deployment."',
    'printf "%s\\n" "Confirm CA permissions in the real PHP/Nginx runtime. Review the Nginx candidate before using it; no service was restarted or reloaded."',
    "ERP_API_INSTALL",
    "",
  );

  const env = needsERP ? [
    "# Merge into the existing ERP .env; preserve all unrelated settings.",
    "# ERP_API_GATEWAY_KEY=<existing key matching this hospital in Gateway>",
    "# ERP_API_TOKEN_SECRET=<existing ERP-only token signing secret>",
    "ERP_API_HOSPITAL_CODE=" + draft.hospitalCode,
    "ERP_API_GATEWAY_CLIENT_CA_FILE=" + caContainerPath,
    "ERP_API_GATEWAY_CLIENT_SPKI_SHA256=" + pin,
    ...(trustedCidrs ? ["ERP_API_TRUSTED_PROXY_CIDRS=" + trustedCidrs] : [
      "# Gateway will detect the real proxy peer once Nginx and ERP configuration is loaded.",
      "# Preserve any existing ERP_API_TRUSTED_PROXY_CIDRS; add the verified result before normal API testing.",
    ]),
    composeAPI
      ? "# Keep ERP_API_PROXY_SECRET in this existing .env; the api template uses it."
      : "# Keep the current proxy-secret owner: existing .env, or proxy.env env_file. Do not define it twice.",
  ].join("\n") : "";
  const compose = !needsERP ? "" : composeAPI
    ? "# Use the existing erp-production Compose api profile, CA mount and Nginx template.\n# No additional private env_file, proxy include or readiness flag is needed."
    : [
      "# Merge with the existing ERP service; retain its current image, volumes and env_file entries.",
      "volumes:",
      "  - " + sq(caPath + ":" + caContainerPath + ":ro"),
      "# If proxy.env is already loaded, keep its existing entry instead of adding it again.",
      "env_file:",
      "  - " + sq(mainEnv),
      "# OMIT the following entry when the existing .env already owns ERP_API_PROXY_SECRET.",
      "  - " + sq(envFile),
    ].join("\n");
  const checks = [
    "# Run checks using the existing deployment project; review before activating anything.",
    needsERP ? composeAPI ? "docker compose --profile api config --quiet" : "docker compose config --quiet" : "",
    needsNginx ? "# Review " + candidate + " and merge only the intended changes into the existing Nginx server block." : "",
    needsNginx ? "nginx -t" : "",
    needsERP ? "# Once Nginx and ERP configuration is loaded, use Gateway automatic proxy-peer discovery before normal API testing." : "",
    needsERP ? "# Apply the verified peer CIDR without clearing existing trust; verify the CA is readable inside ERP." : "",
    "# No restart, reload, migration, firewall change or package installation is performed by this script.",
  ].filter(Boolean).join("\n");
  const target = composeAPI ? "เครื่องชุดติดตั้ง erp-production ที่ใช้ Compose api"
    : draft.role === "combined" ? "เครื่องที่ติดตั้ง ERP และ Nginx ชุดเดียวกัน"
    : draft.role === "erp" ? "เครื่อง ERP (ใช้ proxy secret เดียวกับเครื่อง Nginx)"
    : "เครื่อง Nginx (ใช้ proxy secret เดียวกับเครื่อง ERP)";
  return { errors, script: lines.join("\n"), env, compose, checks, target };
}
