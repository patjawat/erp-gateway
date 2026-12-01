export interface ErpApiConfigDraft {
  domain: string;
  erpPort: string;
  backendHost: string;
  backendScheme?: "http" | "https";
  backendTLSName?: string | null;
  backendCAPath?: string | null;
  rootPath: string | null;
  caPath: string | null;
  secretPath: string | null;
  certificatePath: string | null;
  certificateKeyPath: string | null;
}

export type ErpApiConfigField = keyof ErpApiConfigDraft;
type ConfigValues = Record<ErpApiConfigField, string>;

export function defaultErpApiConfigDraft(): ErpApiConfigDraft {
  return {
    domain: "demo.hospital-erp.org",
    erpPort: "11447",
    backendHost: "127.0.0.1",
    backendScheme: "http",
    backendTLSName: null,
    backendCAPath: null,
    rootPath: null,
    caPath: null,
    secretPath: null,
    certificatePath: null,
    certificateKeyPath: null,
  };
}

function dnsName(value: string): boolean {
  return value.length <= 253 && value.split(".").every((label) =>
    /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label),
  );
}

function publicDomain(value: string): string | null {
  if (value.length > 262) return null;
  const domain = value.trim().replace(/^https:\/\//i, "").replace(/\/$/, "").toLowerCase();
  if (!dnsName(domain) || !domain.includes(".") || !/[a-z]/.test(domain.split(".").at(-1)!)) return null;
  return domain;
}

function backendHost(value: string): boolean {
  if (/^\[[0-9a-f:]+\]$/i.test(value)) {
    try { return new URL(`http://${value}`).hostname === value.toLowerCase(); }
    catch { return false; }
  }
  if (/^[0-9.]+$/.test(value)) {
    const parts = value.split(".");
    return parts.length === 4 && parts.every((part) => /^(0|[1-9]\d{0,2})$/.test(part) && Number(part) <= 255);
  }
  return dnsName(value);
}

function absolutePath(value: string): boolean {
  return value.length <= 1024 && /^\/[a-z0-9_.-]+(?:\/[a-z0-9_.-]+)*$/i.test(value)
    && value.split("/").every((part) => part !== "." && part !== "..");
}

export function buildErpApiConfig(draft: ErpApiConfigDraft) {
  const domain = publicDomain(draft.domain);
  const site = domain?.split(".")[0] || "demo";
  const root = draft.rootPath ?? `/home/cpherp/web-server/source/${site}`;
  const values: ConfigValues = {
    domain: domain || draft.domain,
    erpPort: draft.erpPort,
    backendHost: draft.backendHost,
    backendScheme: draft.backendScheme ?? "http",
    backendTLSName: draft.backendTLSName ?? "",
    backendCAPath: draft.backendCAPath ?? "",
    rootPath: root,
    caPath: draft.caPath ?? `${root}/certs/gateway-client-ca.crt.pem`,
    secretPath: draft.secretPath ?? `${root}/private/proxy-secret.conf`,
    certificatePath: draft.certificatePath ?? `/etc/letsencrypt/live/${domain || "demo.hospital-erp.org"}/fullchain.pem`,
    certificateKeyPath: draft.certificateKeyPath ?? `/etc/letsencrypt/live/${domain || "demo.hospital-erp.org"}/privkey.pem`,
  };
  const errors: Partial<Record<ErpApiConfigField, string>> = {};
  if (!domain) errors.domain = "กรอกโดเมน เช่น demo.hospital-erp.org โดยไม่มีพอร์ตหรือ /api";
  if (!/^\d{1,5}$/.test(draft.erpPort) || Number(draft.erpPort) < 1 || Number(draft.erpPort) > 65535) {
    errors.erpPort = "กรอกพอร์ต ERP เป็นจำนวนเต็ม 1–65535";
  }
  if (!backendHost(draft.backendHost)) errors.backendHost = "กรอกเฉพาะ IP หรือชื่อเครื่อง เช่น 127.0.0.1 หรือ erp";
  if (values.backendScheme !== "http" && values.backendScheme !== "https") errors.backendScheme = "เลือก HTTP หรือ HTTPS สำหรับปลายทาง ERP";
  if (values.backendScheme === "https") {
    if (!dnsName(values.backendTLSName)) errors.backendTLSName = "กรอกชื่อที่ตรงกับใบรับรอง HTTPS ของ ERP โดยไม่มีพอร์ตหรือพาธ";
    if (!absolutePath(values.backendCAPath)) errors.backendCAPath = "กรอกพาธเต็มของ CA ที่ Nginx ใช้ตรวจใบ HTTPS ของ ERP";
  }
  for (const field of ["rootPath", "caPath", "secretPath", "certificatePath", "certificateKeyPath"] as const) {
    if (!absolutePath(values[field])) errors[field] = "ใช้พาธเต็มที่ขึ้นต้นด้วย / ไม่มีช่องว่าง อักขระคำสั่ง หรือ . และ .. เป็นชื่อโฟลเดอร์";
  }
  if (Object.keys(errors).length) return { values, errors, config: "", nginxSteps: null, apiUrl: "" };
  const backend = `${values.backendScheme}://${draft.backendHost}:${Number(draft.erpPort)}`;
  const upstreamTLS = values.backendScheme === "https" ? `    proxy_ssl_server_name on;
    proxy_ssl_name ${values.backendTLSName};
    proxy_ssl_trusted_certificate ${values.backendCAPath};
    proxy_ssl_verify on;
    proxy_ssl_verify_depth 3;
` : "";
  const clientTls = `    ssl_client_certificate ${values.caPath};
    ssl_verify_client optional;
    ssl_verify_depth 2;`;
  const proxyPolicy = `${upstreamTLS}    proxy_cache off;`;
  // Keep these headers together on every location that proxies to ERP, including query aliases.
  const proxyHeaders = `    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $remote_addr;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header X-ERP-TLS-Verify $ssl_client_verify;
    proxy_set_header X-ERP-TLS-Cert $ssl_client_escaped_cert;
    include ${values.secretPath};`;
  const apiLocations = `    location = /api {
        if ($ssl_client_verify != SUCCESS) { return 403; }
        proxy_pass ${backend};
    }

    location ^~ /api/ {
        if ($ssl_client_verify != SUCCESS) { return 403; }
        proxy_pass ${backend};
    }`;

  const nginxSteps = {
    clientTls,
    proxy: `${proxyPolicy}\n${proxyHeaders}`,
    apiLocations,
  };
  const config = `server {
    listen 443 ssl;
    server_name ${domain};

    ssl_certificate ${values.certificatePath};
    ssl_certificate_key ${values.certificateKeyPath};
    ssl_protocols TLSv1.2 TLSv1.3;

${clientTls}

    proxy_http_version 1.1;
${proxyPolicy}
    proxy_set_header Connection "";
${proxyHeaders}

${apiLocations}

    location / {
        proxy_pass ${backend};
    }
}
`;
  return { values, errors, config, nginxSteps, apiUrl: `https://${domain}` };
}
