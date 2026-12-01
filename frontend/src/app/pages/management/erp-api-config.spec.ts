import { describe, expect, it } from "vitest";
import {
  buildErpApiConfig,
  defaultErpApiConfigDraft,
  type ErpApiConfigDraft,
} from "./erp-api-config";

function build(changes: Partial<ErpApiConfigDraft> = {}) {
  return buildErpApiConfig({ ...defaultErpApiConfigDraft(), ...changes });
}

describe("ERP API Nginx configuration", () => {
  it("separates the public HTTPS URL from the internal ERP port", () => {
    const result = build({ domain: "https://DEMO.hospital-erp.org/" });
    expect(result.errors).toEqual({});
    expect(result.apiUrl).toBe("https://demo.hospital-erp.org");
    expect(result.config).toContain("listen 443 ssl;");
    expect(result.config).toContain("server_name demo.hospital-erp.org;");
    expect(result.config.match(/proxy_pass http:\/\/127\.0\.0\.1:11447;/g)).toHaveLength(3);
    expect(result.apiUrl).not.toContain("11447");
    expect(result.config).not.toContain("upstream erp_api_backend");
  });

  it("keeps real handshake assertions inherited by every path, including Yii aliases", () => {
    const config = build().config;
    const firstLocation = config.indexOf("    location");
    const inherited = config.slice(0, firstLocation);
    expect(inherited).toContain("ssl_verify_client optional;");
    expect(inherited).toContain("proxy_set_header X-ERP-TLS-Verify $ssl_client_verify;");
    expect(inherited).toContain("proxy_set_header X-ERP-TLS-Cert $ssl_client_escaped_cert;");
    expect(inherited).toContain("include /home/cpherp/web-server/source/demo/private/proxy-secret.conf;");
    expect(config.slice(firstLocation)).not.toContain("proxy_set_header");
    expect(config.match(/if \(\$ssl_client_verify != SUCCESS\)/g)).toHaveLength(2);
    expect(config).toContain("location = /api");
    expect(config).toContain("location ^~ /api/");
    expect(config).toContain("location /");
    expect(config).not.toMatch(/proxy_pass http:\/\/[^;]+\//);
    expect(config).not.toContain("$http_x_erp");
    expect(config).not.toContain("optional_no_ca");
    expect(config).not.toContain("X-ERP-TLS-Verify SUCCESS");
  });

  it("updates domain-derived paths and accepts an explicitly chosen Docker backend", () => {
    const result = build({ domain: "clinic.example.org", backendHost: "erp", erpPort: "8080" });
    expect(result.errors).toEqual({});
    expect(result.values.rootPath).toBe("/home/cpherp/web-server/source/clinic");
    expect(result.config).toContain("/etc/letsencrypt/live/clinic.example.org/fullchain.pem;");
    expect(result.config).toContain("proxy_pass http://erp:8080;");
    expect(result.apiUrl).toBe("https://clinic.example.org");
  });

  it("verifies upstream HTTPS against the configured CA and certificate name", () => {
    const result = build({
      backendHost: "10.20.30.40", erpPort: "8443", backendScheme: "https",
      backendTLSName: "erp.internal.example.org", backendCAPath: "/srv/erp/ca/server-ca.pem",
    });
    expect(result.errors).toEqual({});
    expect(result.config.match(/proxy_pass https:\/\/10\.20\.30\.40:8443;/g)).toHaveLength(3);
    expect(result.config).toContain("proxy_ssl_server_name on;");
    expect(result.config).toContain("proxy_ssl_name erp.internal.example.org;");
    expect(result.config).toContain("proxy_ssl_trusted_certificate /srv/erp/ca/server-ca.pem;");
    expect(result.config).toContain("proxy_ssl_verify on;");
    expect(result.config).not.toContain("proxy_ssl_verify off");
  });

  it("requires HTTPS CA/name and ignores unused HTTP-only TLS fields", () => {
    expect(build({ backendScheme: "https" }).errors).toMatchObject({ backendTLSName: expect.any(String), backendCAPath: expect.any(String) });
    expect(build({ backendScheme: "https", backendTLSName: "erp;return", backendCAPath: "/tmp/$host" }).config).toBe("");
    expect(build({ backendScheme: "http", backendTLSName: "unused;value", backendCAPath: "unused" }).errors).toEqual({});
  });

  it("preserves independently edited paths while domain defaults follow the new site", () => {
    const result = build({
      domain: "other.example.org",
      caPath: "/home/cpherp/web-server/source/dansai/certs/gateway-client-ca.crt.pem",
      secretPath: "/srv/erp-demo/private/proxy-secret.conf",
      certificatePath: "/srv/tls/fullchain.pem",
      certificateKeyPath: "/srv/tls/privkey.pem",
    });
    expect(result.errors).toEqual({});
    expect(result.config).toContain("ssl_client_certificate /home/cpherp/web-server/source/dansai/certs/gateway-client-ca.crt.pem;");
    expect(result.config).toContain("include /srv/erp-demo/private/proxy-secret.conf;");
    expect(result.config).toContain("ssl_certificate /srv/tls/fullchain.pem;");
    expect(result.values.rootPath).toContain("/other");
  });

  it.each([
    "", "http://demo.example.org", "demo.example.org:11447", "https://demo.example.org:443",
    "https://user:password@demo.example.org", "demo.example.org/api", "demo.example.org?x=1",
    "demo.example.org#admin", "*.example.org", "demo.example.org; include /tmp/a",
    "demo.example.org\nserver {}", "demo.$host", "-demo.example.org", "demo..example.org",
    "a".repeat(64) + ".example.org", "a.".repeat(128) + "org", "127.0.0.1",
  ])("rejects invalid or directive-active domain: %s", (domain) => {
    const result = build({ domain });
    expect(result.errors.domain).toBeTruthy();
    expect(result.config).toBe("");
    expect(result.apiUrl).toBe("");
  });

  it.each(["", "0", "65536", "-1", "1.5", "1e3", "443; return 200", "80\n443"])("rejects invalid ERP port: %s", (erpPort) => {
    const result = build({ erpPort });
    expect(result.errors.erpPort).toBeTruthy();
    expect(result.config).toBe("");
  });

  it.each(["1", "443", "11447", "65535"])("accepts ERP port %s", (erpPort) => {
    expect(build({ erpPort }).errors).toEqual({});
  });

  it.each(["https://erp", "user@erp", "erp:8080", "erp/path", "$host", "erp;return", "999.1.1.1"])("rejects unsafe backend host: %s", (backendHost) => {
    expect(build({ backendHost }).errors.backendHost).toBeTruthy();
    expect(build({ backendHost }).config).toBe("");
  });

  it.each(["relative/ca.pem", "/", "/tmp/../ca.pem", "/tmp/./ca.pem", "/tmp//ca.pem", "/tmp/a;return", "/tmp/$host", "/tmp/a b", "/tmp/\"a\"", "/tmp/a\nb", "/tmp/*.pem", "/tmp/" + "a".repeat(1024)])("rejects unsafe paths in every configurable path: %s", (value) => {
    for (const key of ["rootPath", "caPath", "secretPath", "certificatePath", "certificateKeyPath"] as const) {
      const result = build({ [key]: value });
      expect(result.errors[key], key).toBeTruthy();
      expect(result.config, key).toBe("");
    }
  });
});
