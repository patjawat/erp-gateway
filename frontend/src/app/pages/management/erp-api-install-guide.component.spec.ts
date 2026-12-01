import "@angular/compiler";
import { ɵresolveComponentResources as resolveComponentResources } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { execFileSync } from "node:child_process";
import { createHash, X509Certificate } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { buildErpApiConfig, defaultErpApiConfigDraft } from "./erp-api-config";
import { ErpApiInstallGuideComponent } from "./erp-api-install-guide.component";
import type { GatewayClientTrust } from "./erp-api-install";

const installHTML = readFileSync(resolve(process.cwd(), "src/app/pages/management/erp-api-install-guide.component.html"), "utf8");
const clipboardDescriptor = Object.getOwnPropertyDescriptor(navigator, "clipboard");
let trust: GatewayClientTrust;
let fingerprint: string;
let directory: string;

beforeAll(() => {
  directory = mkdtempSync(join(tmpdir(), "erp-install-ui-"));
  const openssl = (...args: string[]) => execFileSync("rtk", ["proxy", "openssl", ...args], { cwd: directory, stdio: "ignore" });
  openssl("req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256", "-nodes", "-keyout", "ca.key", "-out", "ca.pem", "-days", "2", "-subj", "/CN=Install UI Test CA", "-addext", "basicConstraints=critical,CA:TRUE");
  openssl("req", "-new", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256", "-nodes", "-keyout", "client.key", "-out", "client.csr", "-subj", "/CN=Install UI Test Client");
  writeFileSync(join(directory, "client.ext"), "basicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature\nextendedKeyUsage=clientAuth\n");
  openssl("x509", "-req", "-in", "client.csr", "-CA", "ca.pem", "-CAkey", "ca.key", "-CAcreateserial", "-out", "client.pem", "-days", "1", "-extfile", "client.ext");
  const ca = readFileSync(join(directory, "ca.pem"), "utf8");
  const client = readFileSync(join(directory, "client.pem"), "utf8");
  trust = { status: "ready", message: "Verified synthetic test identity", ca_pem: ca, client_pem: client, ca_fingerprint: createHash("sha256").update(new X509Certificate(ca).raw).digest("hex") };
  fingerprint = createHash("sha256").update(new X509Certificate(client).publicKey.export({ type: "spki", format: "der" })).digest("hex");
});

afterAll(() => { if (directory) rmSync(directory, { recursive: true, force: true }); });
afterEach(() => {
  vi.restoreAllMocks();
  TestBed.resetTestingModule();
  if (clipboardDescriptor) Object.defineProperty(navigator, "clipboard", clipboardDescriptor);
  else Reflect.deleteProperty(navigator, "clipboard");
});

function configuration(https = false) {
  return buildErpApiConfig({ ...defaultErpApiConfigDraft(), rootPath: "/srv/erp/dansai", ...(https ? { backendScheme: "https" as const, backendHost: "erp.internal.example", backendTLSName: "erp.internal.example", backendCAPath: "/etc/ssl/certs/erp.pem" } : {}) });
}

async function render(ready = true, https = false) {
  await resolveComponentResources(async (url) => {
    if (url.endsWith("erp-api-install-guide.component.html")) return installHTML;
    throw new Error("Unexpected component resource: " + url);
  });
  await TestBed.configureTestingModule({ imports: [ErpApiInstallGuideComponent] }).compileComponents();
  const fixture = TestBed.createComponent(ErpApiInstallGuideComponent);
  fixture.componentRef.setInput("config", configuration(https));
  fixture.componentRef.setInput("trust", ready ? trust : null);
  fixture.componentRef.setInput("fingerprint", ready ? fingerprint : "");
  fixture.detectChanges();
  return fixture;
}

function input(fixture: Awaited<ReturnType<typeof render>>, suffix: string, value: string, change = false) {
  const element = (fixture.nativeElement as HTMLElement).querySelector<HTMLInputElement | HTMLSelectElement>(`[id$="-${suffix}"]`)!;
  element.value = value;
  element.dispatchEvent(new Event(change ? "change" : "input", { bubbles: true }));
  fixture.detectChanges();
  return element;
}

function fillERP(fixture: Awaited<ReturnType<typeof render>>) {
  input(fixture, "hospitalCode", "01234");
  input(fixture, "trustedProxyCidrs", "172.18.0.1/32");
}

function scriptButton(element: HTMLElement) {
  return [...element.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent?.includes("คัดลอกสคริปต์สร้างไฟล์"))!;
}

describe("copyable ERP API installation guide", () => {
  it("labels required inputs and prevents copying when identity or deployment inputs are missing", async () => {
    const fixture = await render(false);
    const element: HTMLElement = fixture.nativeElement;
    const hospital = element.querySelector<HTMLInputElement>('[id$="-hospitalCode"]')!;
    expect(element.querySelector(`label[for="${hospital.id}"]`)?.textContent).toContain("รหัสหน่วยงาน 5 หลัก");
    expect(hospital.getAttribute("aria-invalid")).toBe("true");
    expect(hospital.getAttribute("aria-describedby")).toContain(hospital.id + "-error");
    expect(scriptButton(element).disabled).toBe(true);
    expect(element.querySelector<HTMLTextAreaElement>('[id$="-script"]')?.value).toBe("");
    expect(element.querySelector(".requirements")?.textContent).toContain("Gateway");
  });

  it("generates a script from current form values and copies without needing a new render", async () => {
    const fixture = await render();
    fillERP(fixture);
    const element: HTMLElement = fixture.nativeElement;
    expect(scriptButton(element).disabled).toBe(false);
    expect(fixture.componentInstance.generated().env).toContain("ERP_API_HOSPITAL_CODE=01234");
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    fixture.componentInstance.setField("hospitalCode", "54321");
    await fixture.componentInstance.copy("env", element.querySelector<HTMLTextAreaElement>('[id$="-env"]')!);
    expect(writeText).toHaveBeenCalledWith(fixture.componentInstance.generated().env);
    expect(writeText.mock.calls[0][0]).toContain("ERP_API_HOSPITAL_CODE=54321");
  });

  it("selects the complete script for manual copy when Clipboard API is unavailable", async () => {
    const fixture = await render();
    fillERP(fixture);
    Reflect.deleteProperty(navigator, "clipboard");
    const output = (fixture.nativeElement as HTMLElement).querySelector<HTMLTextAreaElement>('[id$="-script"]')!;
    await fixture.componentInstance.copy("script", output);
    expect(output.selectionStart).toBe(0);
    expect(output.selectionEnd).toBe(output.value.length);
    expect(fixture.componentInstance.feedback()).toContain("Ctrl+C");
  });

  it("uses the existing Compose api layout and resets the server role when the deployment changes", async () => {
    const fixture = await render();
    fillERP(fixture);
    input(fixture, "role", "erp", true);
    input(fixture, "deployment", "compose-api", true);
    expect(fixture.componentInstance.draft().role).toBe("combined");
    expect(fixture.componentInstance.draft().erpCaPath).toBe("/etc/erp-api/ca/gateway-client-ca.crt.pem");
    expect((fixture.nativeElement as HTMLElement).querySelector('[id$="-role"]')).toBeNull();
    expect(fixture.componentInstance.generated().script).toContain("/srv/erp/dansai/secrets/api/ca/gateway-client-ca.crt.pem");
    expect(fixture.componentInstance.generated().compose).not.toContain("proxy.env");
  });

  it("selects the separate Nginx target using verified upstream HTTPS without requiring ERP-only fields", async () => {
    const fixture = await render(true, true);
    input(fixture, "role", "nginx", true);
    expect(fixture.componentInstance.generated().errors).toEqual({});
    expect(scriptButton(fixture.nativeElement).disabled).toBe(false);
    expect(fixture.componentInstance.generated().target).toContain("Nginx");
    expect(fixture.componentInstance.generated().script).toContain("proxy_ssl_verify on");
  });

  it("removes copyable output while identity is refreshing and rejects a stale clipboard result", async () => {
    const fixture = await render();
    fillERP(fixture);
    let finish!: () => void;
    const writeText = vi.fn().mockImplementation(() => new Promise<void>((resolve) => { finish = resolve; }));
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    const output = (fixture.nativeElement as HTMLElement).querySelector<HTMLTextAreaElement>('[id$="-script"]')!;
    const copy = fixture.componentInstance.copy("script", output);
    fixture.componentRef.setInput("busy", true);
    fixture.detectChanges();
    finish();
    await copy;
    expect(output.value).toBe("");
    expect(scriptButton(fixture.nativeElement).disabled).toBe(true);
    expect(fixture.componentInstance.feedback()).toBe("");
  });

  it("ignores pending copy feedback after destruction", async () => {
    const fixture = await render();
    fillERP(fixture);
    let finish!: () => void;
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: () => new Promise<void>((resolve) => { finish = resolve; }) } });
    const copy = fixture.componentInstance.copy("script", (fixture.nativeElement as HTMLElement).querySelector<HTMLTextAreaElement>('[id$="-script"]')!);
    fixture.destroy();
    finish();
    await copy;
    expect(fixture.componentInstance.feedback()).toBe("");
  });
});
