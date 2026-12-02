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

function mockApi() {
  return { authenticated: signal(true), post: vi.fn() };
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

function gatewayPeerButton(element: HTMLElement) {
  return [...element.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent?.trim() === "ตรวจ IP จาก Gateway")!;
}

function peerResult(overrides: Partial<{ hospital_code: string; api_url: string; peer_ip: string; peer_cidr: string }> = {}) {
  return { hospital_code: "01234", api_url: "https://demo.hospital-erp.org", peer_ip: "172.18.0.1", peer_cidr: "172.18.0.1/32", ...overrides };
}

async function settle(fixture: Awaited<ReturnType<typeof render>>) {
  await fixture.whenStable();
  fixture.detectChanges();
}

describe("copyable ERP API installation guide", () => {
  it("copies the exact Docker CIDR command for Nginx running on the ERP Docker host", async () => {
    const api = mockApi();
    const fixture = await render(false, false, api, "manual");
    const element: HTMLElement = fixture.nativeElement;
    const commandSelector = '[id$="-docker-cidr-command"]';
    const command = String.raw`docker inspect -f '{{range .NetworkSettings.Networks}}{{if .Gateway}}{{printf "%s/32\n" .Gateway}}{{end}}{{end}}' demo`;
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });

    expect(element.querySelector<HTMLTextAreaElement>(commandSelector)?.value).toBe(command);
    const copyCommand = [...element.querySelectorAll("button")].find((control) => control.textContent?.trim() === "คัดลอกคำสั่ง Docker")!;
    copyCommand.click();
    await settle(fixture);
    expect(writeText).toHaveBeenCalledExactlyOnceWith(command);
    expect(api.post).not.toHaveBeenCalled();

    input(fixture, "role", "erp", true);
    expect(element.querySelector(commandSelector)).toBeNull();
    input(fixture, "deployment", "compose-api", true);
    expect(element.querySelector(commandSelector)).toBeNull();
  });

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

  it("preserves shared settings and manually entered CIDRs when switching creation methods", async () => {
    const api = mockApi();
    const fixture = await render(true, false, api);
    fillERP(fixture);
    input(fixture, "trustedProxyCidrs", "172.18.0.1/32,2001:db8::4/128");
    const shared = { ...fixture.componentInstance.draft() };
    fixture.componentInstance.selectMethod("manual");
    fixture.detectChanges();
    expect(fixture.componentInstance.draft()).toEqual(shared);
    expect(fixture.nativeElement.querySelector('[id$="-trustedProxyCidrs"]').value).toBe(shared.trustedProxyCidrs);
    fixture.componentInstance.selectMethod("script");
    fixture.detectChanges();
    expect(fixture.componentInstance.draft()).toEqual(shared);
    expect(fixture.nativeElement.querySelector('[id$="-hospitalCode"]').value).toBe("01234");
    expect(fixture.componentInstance.generated().env).toContain("ERP_API_TRUSTED_PROXY_CIDRS=" + shared.trustedProxyCidrs);
    expect(api.post).not.toHaveBeenCalled();
  });

  it("accepts manual IPv4 and IPv6 CIDRs without sending browser requests", async () => {
    const api = mockApi();
    const fixture = await render(true, false, api);
    vi.useFakeTimers();
    fillERP(fixture);
    const output = (fixture.nativeElement as HTMLElement).querySelector<HTMLInputElement>('[id$="-trustedProxyCidrs"]')!;
    expect(output.readOnly).toBe(false);
    for (const [entered, normalized] of [
      ["172.18.0.1/32", "172.18.0.1/32"],
      ["2001:db8::4/128", "2001:db8::4/128"],
      ["172.18.0.1/32, 2001:db8::4/128", "172.18.0.1/32,2001:db8::4/128"],
    ]) {
      input(fixture, "trustedProxyCidrs", entered);
      expect(output.value).toBe(entered);
      expect(output.getAttribute("aria-invalid")).toBe("false");
      expect(fixture.componentInstance.generated().env).toContain("ERP_API_TRUSTED_PROXY_CIDRS=" + normalized);
      expect(scriptButton(fixture.nativeElement).disabled).toBe(false);
      await vi.advanceTimersByTimeAsync(1000);
    }
    expect(api.post).not.toHaveBeenCalled();
  });

  it("checks through the current Gateway session only on click and offers the complete .env line", async () => {
    const api = mockApi();
    api.post.mockResolvedValue(peerResult());
    const fixture = await render(true, false, api);
    fillERP(fixture);
    vi.useFakeTimers();
    await vi.advanceTimersByTimeAsync(1000);
    expect(api.post).not.toHaveBeenCalled();
    expect(fixture.nativeElement.querySelector('[id$="-peer-command"]')).toBeNull();
    expect(fixture.nativeElement.textContent).not.toContain("access log");
    const button = gatewayPeerButton(fixture.nativeElement);
    expect(button).toBeDefined();
    expect(button.disabled).toBe(false);
    button.click();
    await vi.advanceTimersByTimeAsync(0);
    fixture.detectChanges();
    expect(api.post).toHaveBeenCalledExactlyOnceWith("hospitals/proxy-peer", { hospital_code: "01234", expected_domain: "demo.hospital-erp.org" });
    expect(api.authenticated()).toBe(true);
    expect(fixture.nativeElement.querySelector('[id$="-trustedProxyCidrs"]').value).toBe("172.18.0.1/32");
    const output = fixture.nativeElement.querySelector('[id$="-peer-env-line"]') as HTMLTextAreaElement;
    expect(output.readOnly).toBe(true);
    expect(output.value).toBe("ERP_API_TRUSTED_PROXY_CIDRS=172.18.0.1/32");
    expect(fixture.componentInstance.generated().env).toContain(output.value);
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    const copyLine = [...(fixture.nativeElement as HTMLElement).querySelectorAll<HTMLButtonElement>("button")].find((control) => control.textContent?.trim() === "คัดลอกบรรทัด .env")!;
    expect(copyLine.disabled).toBe(false);
    copyLine.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(writeText).toHaveBeenCalledExactlyOnceWith("ERP_API_TRUSTED_PROXY_CIDRS=172.18.0.1/32");
    expect(api.post).toHaveBeenCalledTimes(1);
  });

  it("accepts a complete .env assignment pasted into the CIDR field", async () => {
    const api = mockApi();
    const fixture = await render(true, false, api);
    fillERP(fixture);
    input(fixture, "trustedProxyCidrs", "ERP_API_TRUSTED_PROXY_CIDRS=172.18.0.1/32,2001:db8::4/128");
    const line = "ERP_API_TRUSTED_PROXY_CIDRS=172.18.0.1/32,2001:db8::4/128";
    expect(fixture.componentInstance.generated().errors).toEqual({});
    expect(fixture.componentInstance.generated().env).toContain(line);
    expect(fixture.nativeElement.querySelector('[id$="-peer-env-line"]').value).toBe(line);
    expect(api.post).not.toHaveBeenCalled();
  });

  for (const invalid of [
    { hospital_code: "54321" },
    { api_url: "https://other.example.org" },
    { api_url: "https://demo.hospital-erp.org.attacker.example" },
    { peer_cidr: "172.18.0.1/24" },
    { peer_cidr: "0.0.0.0/0" },
    { peer_ip: "999.1.1.1", peer_cidr: "999.1.1.1/32" },
  ]) {
    it("rejects a Gateway peer response that does not match the selected exact route: " + JSON.stringify(invalid), async () => {
      const api = mockApi();
      api.post.mockResolvedValue(peerResult(invalid));
      const fixture = await render(true, false, api);
      fillERP(fixture);
      gatewayPeerButton(fixture.nativeElement).click();
      await settle(fixture);
      expect(api.post).toHaveBeenCalledTimes(1);
      expect(fixture.componentInstance.draft().trustedProxyCidrs).toBe("");
      expect(fixture.nativeElement.querySelector('[id$="-peer-env-line"]').value).toBe("");
      expect(fixture.nativeElement.querySelector('[role="alert"]')?.textContent).toBeTruthy();
      expect(api.authenticated()).toBe(true);
    });
  }

  for (const context of ["hospital", "domain", "backend"] as const) {
    it("ignores a late Gateway result when the " + context + " changes during the request", async () => {
      const api = mockApi();
      let finish!: (value: ReturnType<typeof peerResult>) => void;
      api.post.mockReturnValue(new Promise<ReturnType<typeof peerResult>>((resolve) => { finish = resolve; }));
      const fixture = await render(true, false, api);
      fillERP(fixture);
      gatewayPeerButton(fixture.nativeElement).click();
      expect(api.post).toHaveBeenCalledTimes(1);
      if (context === "hospital") input(fixture, "hospitalCode", "54321");
      else fixture.componentRef.setInput("config", buildErpApiConfig({
        ...defaultErpApiConfigDraft(), rootPath: "/srv/erp/dansai",
        ...(context === "domain" ? { domain: "other.example.org" } : { backendHost: "127.0.0.2" }),
      }));
      finish(peerResult());
      await settle(fixture);
      expect(fixture.componentInstance.draft().trustedProxyCidrs).toBe("");
      expect(fixture.nativeElement.querySelector('[id$="-peer-env-line"]').value).toBe("");
      expect(api.post).toHaveBeenCalledTimes(1);
      expect(api.authenticated()).toBe(true);
    });
  }

  it("keeps bootstrap files available with a blank CIDR and never emits a clearing assignment", async () => {
    const api = mockApi();
    const fixture = await render(true, false, api);
    fillERP(fixture);
    input(fixture, "trustedProxyCidrs", "172.18.0.1/32");
    for (const blank of ["", " \t"]) {
      input(fixture, "trustedProxyCidrs", blank);
      expect(fixture.componentInstance.generated().errors).toEqual({});
      expect(scriptButton(fixture.nativeElement).disabled).toBe(false);
      expect(fixture.componentInstance.generated().env).not.toMatch(/^ERP_API_TRUSTED_PROXY_CIDRS=/m);
      expect(fixture.componentInstance.generated().env).toContain("Preserve any existing ERP_API_TRUSTED_PROXY_CIDRS");
      expect(fixture.nativeElement.querySelector('[id$="-peer-env-line"]').value).toBe("");
    }
    expect(api.post).not.toHaveBeenCalled();
  });

  it("labels invalid manual CIDRs and blocks generated output, including all-address masks", async () => {
    const fixture = await render();
    fillERP(fixture);
    for (const value of ["0.0.0.0/0", "::/0", "999.1.1.1/32", "10.0.0.1/33", "172.18.0.1/32;id"]) {
      const field = input(fixture, "trustedProxyCidrs", value);
      expect(field.getAttribute("aria-invalid")).toBe("true");
      expect(field.getAttribute("aria-describedby")).toContain(field.id + "-error");
      expect(fixture.nativeElement.querySelector(`[id="${field.id}-error"]`)?.textContent).toBeTruthy();
      expect(fixture.componentInstance.generated().errors.trustedProxyCidrs).toBeTruthy();
      expect(fixture.componentInstance.generated().env).toBe("");
      expect(fixture.componentInstance.generated().script).toBe("");
      expect(scriptButton(fixture.nativeElement).disabled).toBe(true);
      expect(fixture.nativeElement.querySelector('[id$="-peer-env-line"]').value).toBe("");
    }
  });

  for (const context of ["hospital", "domain", "backend", "deployment"] as const) {
    it("clears a previously entered CIDR when the " + context + " changes", async () => {
      const api = mockApi();
      const fixture = await render(true, false, api);
      fillERP(fixture);
      input(fixture, "trustedProxyCidrs", "172.18.0.1/32");
      if (context === "hospital") input(fixture, "hospitalCode", "54321");
      else if (context === "deployment") input(fixture, "deployment", "compose-api", true);
      else fixture.componentRef.setInput("config", buildErpApiConfig({
        ...defaultErpApiConfigDraft(), rootPath: "/srv/erp/dansai",
        ...(context === "domain" ? { domain: "other.example.org" } : { backendHost: "127.0.0.2" }),
      }));
      fixture.detectChanges();
      expect(fixture.componentInstance.draft().trustedProxyCidrs).toBe("");
      expect(fixture.nativeElement.querySelector('[id$="-trustedProxyCidrs"]').value).toBe("");
      expect(fixture.componentInstance.generated().env).not.toMatch(/^ERP_API_TRUSTED_PROXY_CIDRS=/m);
      expect(api.post).not.toHaveBeenCalled();
    });
  }

  it("offers an editable CIDR field before certificate loading finishes and the Gateway action on HTTP", async () => {
    const api = mockApi();
    const fixture = await render(false, false, api);
    fixture.componentRef.setInput("busy", true);
    fixture.detectChanges();
    fillERP(fixture);
    const field = input(fixture, "trustedProxyCidrs", "2001:db8::4/128") as HTMLInputElement;
    expect(field.readOnly).toBe(false);
    expect(field.disabled).toBe(false);
    expect(fixture.componentInstance.draft().trustedProxyCidrs).toBe("2001:db8::4/128");
    expect(fixture.componentInstance.peerCommand()).toBe("");
    const command = fixture.nativeElement.querySelector('[id$="-peer-command"]') as HTMLTextAreaElement;
    expect(command).toBeNull();
    expect(gatewayPeerButton(fixture.nativeElement)).toBeDefined();
    expect([...(fixture.nativeElement as HTMLElement).querySelectorAll("button")].some((button) => button.textContent?.includes("คัดลอกคำสั่งตรวจ IP"))).toBe(false);
    fixture.componentRef.setInput("trust", trust);
    fixture.componentRef.setInput("fingerprint", fingerprint);
    fixture.componentRef.setInput("busy", false);
    fixture.detectChanges();
    expect(field.value).toBe("2001:db8::4/128");
    expect(fixture.componentInstance.generated().env).toContain("ERP_API_TRUSTED_PROXY_CIDRS=2001:db8::4/128");
    expect(api.post).not.toHaveBeenCalled();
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
    expect(fixture.nativeElement.querySelector('[id$="-erpCaPath"]')).toBeNull();
    expect(fixture.componentInstance.generated().env).not.toContain("ERP_API_GATEWAY_CLIENT_CA_FILE");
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
    expect((fixture.nativeElement as HTMLElement).querySelector('[id$="-trustedProxyCidrs"]')).toBeNull();
    expect((fixture.nativeElement as HTMLElement).querySelector('[id$="-peer-command"]')).toBeNull();
    expect((fixture.nativeElement as HTMLElement).querySelector('[id$="-peer-env-line"]')).toBeNull();
    expect(gatewayPeerButton(fixture.nativeElement)).toBeUndefined();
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
