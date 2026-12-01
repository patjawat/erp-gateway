import "@angular/compiler";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildErpApiConfig, defaultErpApiConfigDraft } from "./erp-api-config";
import { ErpApiPrivateGuideComponent } from "./erp-api-private-guide.component";

const directories: string[] = [];
const clipboardDescriptor = Object.getOwnPropertyDescriptor(navigator, "clipboard");
const secret = "Synthetic_Proxy_Secret_012345678901234";

afterEach(() => {
  for (const path of directories.splice(0)) rmSync(path, { recursive: true, force: true });
  vi.restoreAllMocks();
  if (clipboardDescriptor) Object.defineProperty(navigator, "clipboard", clipboardDescriptor);
  else Reflect.deleteProperty(navigator, "clipboard");
});

function guide(rootPath = "/srv/erp/dansai", secretPath: string | null = null) {
  const component = new ErpApiPrivateGuideComponent();
  component.config = buildErpApiConfig({ ...defaultErpApiConfigDraft(), domain: "", rootPath, secretPath });
  return component;
}

function workspace() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "erp-private-manual-")));
  directories.push(root);
  return { root, run: (script: string) => spawnSync("rtk", ["proxy", "sh"], { input: script, encoding: "utf8" }) };
}

describe("manual private-file instructions using ERP .env", () => {
  it("uses only the current main .env without requiring domain or Gateway identity", () => {
    const component = guide();
    expect(component.pathError).toBe("");
    expect(component.paths.mainEnv).toBe("/srv/erp/dansai/.env");
    expect(component.envEditorCommand).toContain(component.paths.mainEnv);
    expect(component.nginxCommand).not.toContain("proxy.env");
    expect(component.envTemplate.replace(/<[^>]+>/, secret)).toBe("ERP_API_PROXY_SECRET=" + secret);
  });

  it.each([
    ["/srv/erp/$(id)", null],
    ["/srv/erp/dansai", "/proxy-secret.conf"],
    ["/srv/erp/dansai", "/srv/erp/dansai/.env"],
    ["/srv/erp/dansai", "/srv/erp/dansai/certs/proxy-secret.conf"],
  ])("withholds commands for unsafe or colliding paths %s / %s", (root, path) => {
    const component = guide(root, path);
    expect(component.pathError).not.toBe("");
    expect(component.nginxCommand).toBe("");
    expect(component.envEditorCommand).toBe("");
  });

  it("offers no ERP file or random generation on a separate Nginx server and no private files on ERP-only", () => {
    const component = guide();
    component.role = "nginx";
    expect(component.envEditorCommand).toBe("");
    expect(component.envTemplate).toBe("");
    expect(component.generateCommand).toBe("");
    expect(component.nginxCommand).toContain("ask_secret");
    component.role = "erp";
    expect(component.envEditorCommand).not.toBe("");
    expect(component.nginxCommand).toBe("");
    expect(component.permissionsCommand).toBe("");
  });

  it("derives a restricted Nginx include from quoted .env values, preserves source and retains the same file", () => {
    for (const value of [secret, '\"' + secret + '\" # retained comment', "'" + secret + "'"]) {
      const { root, run } = workspace();
      const component = guide(root);
      const original = "OTHER_SETTING=retained\nERP_API_PROXY_SECRET=" + value + "\n";
      writeFileSync(component.paths.mainEnv, original);
      const result = run(component.nginxCommand);
      expect(result.status, result.stderr).toBe(0);
      expect(statSync(component.paths.directory).mode & 0o777).toBe(0o700);
      expect(statSync(component.paths.secret).mode & 0o777).toBe(0o600);
      expect(readFileSync(component.paths.secret, "utf8")).toBe('proxy_set_header X-ERP-Proxy-Secret "' + secret + '";\n');
      expect(readFileSync(component.paths.mainEnv, "utf8")).toBe(original);
      expect(existsSync(join(component.paths.directory, "proxy.env"))).toBe(false);
      expect(result.stdout + result.stderr).not.toContain(secret);
      const before = statSync(component.paths.secret).ino;
      expect(run(component.nginxCommand).status).toBe(0);
      expect(statSync(component.paths.secret).ino).toBe(before);
    }
  });

  it.each(["", "ERP_API_PROXY_SECRET=\n", "ERP_API_PROXY_SECRET=short\n", "ERP_API_PROXY_SECRET=" + secret + "\nERP_API_PROXY_SECRET=" + secret + "\n"])("fails before creation when the sole .env source is missing or invalid: %s", (content) => {
    const { root, run } = workspace();
    const component = guide(root);
    if (content) writeFileSync(component.paths.mainEnv, content);
    const result = run(component.nginxCommand);
    expect(result.status).not.toBe(0);
    expect(existsSync(component.paths.directory)).toBe(false);
  });

  it("never falls back to an old proxy.env source", () => {
    const { root, run } = workspace();
    const component = guide(root);
    mkdirSync(component.paths.directory, { mode: 0o700 });
    const oldFile = join(component.paths.directory, "proxy.env");
    const oldContent = "ERP_API_PROXY_SECRET=" + secret + "\n";
    writeFileSync(oldFile, oldContent, { mode: 0o600 });
    expect(run(component.nginxCommand).status).not.toBe(0);
    expect(existsSync(component.paths.secret)).toBe(false);
    expect(readFileSync(oldFile, "utf8")).toBe(oldContent);
  });

  it("preserves a conflicting include and rejects symlink destinations", () => {
    const { root, run } = workspace();
    const component = guide(root);
    writeFileSync(component.paths.mainEnv, "ERP_API_PROXY_SECRET=" + secret + "\n");
    mkdirSync(component.paths.directory, { mode: 0o700 });
    const conflicting = 'proxy_set_header X-ERP-Proxy-Secret "Different_Secret_012345678901234567";\n';
    writeFileSync(component.paths.secret, conflicting, { mode: 0o600 });
    expect(run(component.nginxCommand).status).not.toBe(0);
    expect(readFileSync(component.paths.secret, "utf8")).toBe(conflicting);
    rmSync(component.paths.secret);
    const target = join(root, "untouched");
    symlinkSync(target, component.paths.secret);
    expect(run(component.nginxCommand).status).not.toBe(0);
    expect(existsSync(target)).toBe(false);
  });

  it("selects the full current derived-file command when clipboard access is unavailable", async () => {
    const component = guide();
    Reflect.deleteProperty(navigator, "clipboard");
    const output = document.createElement("textarea");
    const details = document.createElement("details");
    details.append(output);
    document.body.append(details);
    try {
      await component.copy("nginx", output);
      expect(output.value).toBe(component.nginxCommand);
      expect(details.open).toBe(true);
      expect(output.selectionEnd).toBe(output.value.length);
      expect(component.feedback()).toContain("Ctrl+C");
    } finally { details.remove(); }
  });
});
