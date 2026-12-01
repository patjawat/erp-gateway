import "@angular/compiler";
import { signal, ɵresolveComponentResources as resolveComponentResources } from "@angular/core";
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
import { GatewayApi } from "../../core/api.service";
import type { ProxyPeerResponse } from "./management.models";

const installHTML = readFileSync(resolve(process.cwd(), "src/app/pages/management/erp-api-install-guide.component.html"), "utf8");
const privateHTML = readFileSync(resolve(process.cwd(), "src/app/pages/management/erp-api-private-guide.component.html"), "utf8");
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
  vi.useRealTimers();
});

function configuration(https = false) {
  return buildErpApiConfig({ ...defaultErpApiConfigDraft(), rootPath: "/srv/erp/dansai", ...(https ? { backendScheme: "https" as const, backendHost: "erp.internal.example", backendTLSName: "erp.internal.example", backendCAPath: "/etc/ssl/certs/erp.pem" } : {}) });
}

function peer(hospitalCode = "01234", ip = "172.18.0.1"): ProxyPeerResponse {
  return { hospital_code: hospitalCode, api_url: "https://demo.hospital-erp.org", peer_ip: ip, peer_cidr: ip + (ip.includes(":") ? "/128" : "/32") };
}

function mockApi() {
  return { authenticated: signal(true), post: vi.fn().mockRejectedValue(new Error("โหลด Nginx และ ERP config ก่อนตรวจหา IP")) };
}

async function render(ready = true, https = false, api = mockApi(), method: "manual" | "script" = "script") {
  await resolveComponentResources(async (url) => {
    if (url.endsWith("erp-api-install-guide.component.html")) return installHTML;
    if (url.endsWith("erp-api-private-guide.component.html")) return privateHTML;
    throw new Error("Unexpected component resource: " + url);
  });
  await TestBed.configureTestingModule({ imports: [ErpApiInstallGuideComponent], providers: [{ provide: GatewayApi, useValue: api }] }).compileComponents();
  const fixture = TestBed.createComponent(ErpApiInstallGuideComponent);
  fixture.componentRef.setInput("config", configuration(https));
  fixture.componentRef.setInput("trust", ready ? trust : null);
  fixture.componentRef.setInput("fingerprint", ready ? fingerprint : "");
  fixture.componentInstance.selectMethod(method);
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
}

function scriptButton(element: HTMLElement) {
  return [...element.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent?.includes("คัดลอกสคริปต์สร้างไฟล์"))!;
}

describe("copyable ERP API installation guide", () => {
  it("offers manual private-file steps before any Gateway identity or hospital inputs are ready", async () => {
    const api = mockApi();
    const fixture = await render(false, false, api, "manual");
    fixture.componentRef.setInput("busy", true);
    fixture.detectChanges();
    const element: HTMLElement = fixture.nativeElement;
    expect(element.querySelector<HTMLInputElement>('input[value="manual"]')?.checked).toBe(true);
    const manual = element.querySelector("gw-erp-api-private-guide")!;
    expect(manual.querySelector<HTMLTextAreaElement>('[id$="-env-editor"]')?.value).toContain("/srv/erp/dansai/.env");
    expect([...manual.querySelectorAll<HTMLTextAreaElement>("textarea")].map((output) => output.value).join("\n")).not.toContain("proxy.env");
    expect(manual.textContent).toContain("proxy-secret.conf");
    expect(manual.querySelectorAll("ol > li").length).toBeGreaterThanOrEqual(4);
    expect(manual.compareDocumentPosition(element.querySelector('[id$="-hospitalCode"]')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(element.querySelector('[id$="-script"]')).toBeNull();
    expect(api.post).not.toHaveBeenCalled();
  });

  it("shares deployment choices between methods and uses the existing Compose secret owner", async () => {
    const fixture = await render(false, false, mockApi(), "manual");
    input(fixture, "role", "nginx", true);
    expect(fixture.nativeElement.querySelector("gw-erp-api-private-guide").textContent).toContain("proxy-secret.conf");
    fixture.componentInstance.selectMethod("script");
    fixture.detectChanges();
    expect(fixture.componentInstance.draft().role).toBe("nginx");
    expect(fixture.nativeElement.querySelector("gw-erp-api-private-guide")).toBeNull();
    fixture.componentInstance.selectMethod("manual");
    fixture.detectChanges();
    expect(fixture.componentInstance.draft().role).toBe("nginx");
    input(fixture, "deployment", "compose-api", true);
    expect(fixture.nativeElement.querySelector("gw-erp-api-private-guide")).toBeNull();
    expect(fixture.nativeElement.textContent).toContain(".env เดิม");
    expect(fixture.nativeElement.textContent).toContain("Nginx template เดิม");
  });

  it("preserves shared settings and a verified peer when switching creation methods", async () => {
    const api = mockApi();
    api.post.mockResolvedValue(peer());
    const fixture = await render(true, false, api);
    vi.useFakeTimers();
    fillERP(fixture);
    await vi.advanceTimersByTimeAsync(351);
    fixture.componentInstance.selectMethod("manual");
    fixture.detectChanges();
    await vi.advanceTimersByTimeAsync(351);
    expect(api.post).toHaveBeenCalledTimes(1);
    expect(fixture.componentInstance.draft().hospitalCode).toBe("01234");
    expect(fixture.componentInstance.draft().trustedProxyCidrs).toBe("172.18.0.1/32");
    expect(fixture.nativeElement.querySelector('[id$="-trustedProxyCidrs"]').value).toBe("172.18.0.1/32");
    fixture.componentInstance.selectMethod("script");
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[id$="-hospitalCode"]').value).toBe("01234");
    await vi.advanceTimersByTimeAsync(351);
    expect(api.post).toHaveBeenCalledTimes(1);
  });

  it("prepares files without asking for an IP and automatically fills a verified exact peer after debounce", async () => {
    const api = mockApi();
    api.post.mockResolvedValue(peer());
    const fixture = await render(true, false, api);
    vi.useFakeTimers();
    fillERP(fixture);
    const output = (fixture.nativeElement as HTMLElement).querySelector<HTMLInputElement>('[id$="-trustedProxyCidrs"]')!;
    expect(output.readOnly).toBe(true);
    expect(scriptButton(fixture.nativeElement).disabled).toBe(false);
    expect(fixture.componentInstance.generated().env).not.toMatch(/^ERP_API_TRUSTED_PROXY_CIDRS=/m);
    expect(api.post).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(351);
    fixture.detectChanges();
    expect(api.post).toHaveBeenCalledExactlyOnceWith("hospitals/proxy-peer", { hospital_code: "01234", expected_domain: "demo.hospital-erp.org" });
    expect(output.value).toBe("172.18.0.1/32");
    expect(fixture.componentInstance.generated().env).toContain("ERP_API_TRUSTED_PROXY_CIDRS=172.18.0.1/32");
  });

  it("keeps bootstrap output available after discovery failure and retries without guessing", async () => {
    const api = mockApi();
    const fixture = await render(true, false, api);
    vi.useFakeTimers();
    fillERP(fixture);
    await vi.advanceTimersByTimeAsync(351);
    fixture.detectChanges();
    expect(fixture.componentInstance.peerError()).toContain("โหลด Nginx");
    expect(fixture.componentInstance.draft().trustedProxyCidrs).toBe("");
    expect(scriptButton(fixture.nativeElement).disabled).toBe(false);
    api.post.mockResolvedValue(peer("01234", "2001:db8::4"));
    const retry = [...(fixture.nativeElement as HTMLElement).querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent?.includes("ตรวจหา IP อีกครั้ง"))!;
    retry.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(fixture.componentInstance.draft().trustedProxyCidrs).toBe("2001:db8::4/128");
    expect(fixture.componentInstance.peerError()).toBe("");
  });

  it("allows one request at a time and ignores an old hospital response before requesting the latest code", async () => {
    const api = mockApi();
    let finish!: (response: ProxyPeerResponse) => void;
    api.post.mockReturnValueOnce(new Promise<ProxyPeerResponse>((resolve) => { finish = resolve; })).mockResolvedValue(peer("54321", "172.19.0.1"));
    const fixture = await render(true, false, api);
    vi.useFakeTimers();
    fillERP(fixture);
    await vi.advanceTimersByTimeAsync(351);
    input(fixture, "hospitalCode", "54321");
    await vi.advanceTimersByTimeAsync(351);
    expect(api.post).toHaveBeenCalledTimes(1);
    expect(fixture.componentInstance.draft().trustedProxyCidrs).toBe("");
    finish(peer());
    await vi.advanceTimersByTimeAsync(0);
    expect(api.post).toHaveBeenCalledTimes(2);
    expect(api.post.mock.calls[1][1].hospital_code).toBe("54321");
    expect(fixture.componentInstance.draft().trustedProxyCidrs).toBe("172.19.0.1/32");
  });

  it("invalidates discovered peers immediately on configuration change and when the session expires", async () => {
    const api = mockApi();
    api.post.mockResolvedValue(peer());
    const fixture = await render(true, false, api);
    vi.useFakeTimers();
    fillERP(fixture);
    await vi.advanceTimersByTimeAsync(351);
    expect(fixture.componentInstance.observedPeers()).toEqual(["172.18.0.1/32"]);
    fixture.componentRef.setInput("config", buildErpApiConfig({ ...defaultErpApiConfigDraft(), domain: "other.example.org" }));
    expect(fixture.componentInstance.draft().trustedProxyCidrs).toBe("");
    api.authenticated.set(false);
    fixture.detectChanges();
    await vi.advanceTimersByTimeAsync(351);
    expect(api.post).toHaveBeenCalledTimes(1);
    expect(fixture.componentInstance.observedPeers()).toEqual([]);
  });

  it("deduplicates observed peers and preserves verified rows on retry failures without widening a subnet", async () => {
    const api = mockApi();
    api.post.mockResolvedValueOnce(peer()).mockResolvedValueOnce(peer()).mockResolvedValueOnce(peer("01234", "172.18.0.2")).mockRejectedValueOnce(new Error("connection unavailable"));
    const fixture = await render(true, false, api);
    vi.useFakeTimers();
    fillERP(fixture);
    await vi.advanceTimersByTimeAsync(351);
    for (let attempt = 0; attempt < 3; attempt++) {
      fixture.componentInstance.retryDiscovery();
      await vi.advanceTimersByTimeAsync(0);
    }
    expect(fixture.componentInstance.draft().trustedProxyCidrs).toBe("172.18.0.1/32,172.18.0.2/32");
    expect(fixture.componentInstance.peerError()).toContain("connection unavailable");
  });

  it("does not accept a mismatched response or populate discovery after destruction", async () => {
    const api = mockApi();
    api.post.mockResolvedValueOnce({ ...peer(), peer_cidr: "0.0.0.0/0" });
    const fixture = await render(true, false, api);
    vi.useFakeTimers();
    fillERP(fixture);
    await vi.advanceTimersByTimeAsync(351);
    expect(fixture.componentInstance.draft().trustedProxyCidrs).toBe("");
    expect(fixture.componentInstance.peerError()).toContain("ไม่ตรง");
    let finish!: (response: ProxyPeerResponse) => void;
    api.post.mockReturnValueOnce(new Promise<ProxyPeerResponse>((resolve) => { finish = resolve; }));
    fixture.componentInstance.retryDiscovery();
    fixture.destroy();
    finish(peer());
    await vi.advanceTimersByTimeAsync(0);
    expect(fixture.componentInstance.draft().trustedProxyCidrs).toBe("");
    expect(fixture.componentInstance.detectedPeer()).toBeNull();
  });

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
