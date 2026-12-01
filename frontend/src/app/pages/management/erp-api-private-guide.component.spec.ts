import "@angular/compiler";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildErpApiConfig, defaultErpApiConfigDraft } from "./erp-api-config";
import { ErpApiPrivateGuideComponent } from "./erp-api-private-guide.component";

const directories: string[] = [];
const clipboardDescriptor = Object.getOwnPropertyDescriptor(navigator, "clipboard");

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
  const root = mkdtempSync(join(tmpdir(), "erp-private-manual-"));
  directories.push(root);
  const bin = join(root, "bin");
  mkdirSync(bin);
  const editor = join(bin, "nano");
  writeFileSync(editor, "#!/bin/sh\nexit 0\n");
  chmodSync(editor, 0o700);
  return { root, run: (command: string) => execFileSync("rtk", ["proxy", "sh", "-c", command], {
    env: { ...process.env, PATH: bin + ":" + process.env.PATH }, stdio: "pipe",
  }) };
}

describe("manual private-file instructions", () => {
  it("uses current installation paths without requiring domain or identity setup", () => {
    const component = guide();
    expect(component.pathError).toBe("");
    expect(component.paths.env).toBe("/srv/erp/dansai/private/proxy.env");
    expect(component.envEditorCommand).toContain(component.paths.env);
    expect(component.nginxEditorCommand).toContain(component.paths.secret);
    expect(component.envTemplate.replace(/<[^>]+>/, "a".repeat(64))).toBe("ERP_API_PROXY_SECRET=" + "a".repeat(64));
    expect(component.nginxTemplate.replace(/<[^>]+>/, "a".repeat(64))).toBe('proxy_set_header X-ERP-Proxy-Secret "' + "a".repeat(64) + '";');
  });

  it.each([
    ["/srv/erp/$(id)", null],
    ["/srv/erp/dansai", "/proxy-secret.conf"],
    ["/srv/erp/dansai", "/srv/erp/dansai/private/proxy.env"],
    ["/srv/erp/dansai", "/srv/erp/dansai/.env"],
    ["/srv/erp/dansai", "/srv/erp/dansai/certs/proxy-secret.conf"],
  ])("withholds commands for unsafe or colliding paths %s / %s", (root, secret) => {
    const component = guide(root, secret);
    expect(component.pathError).not.toBe("");
    expect(component.directoryCommand).toBe("");
    expect(component.envEditorCommand).toBe("");
    expect(component.nginxEditorCommand).toBe("");
  });

  it("shows only the files appropriate to a separate server and never generates a Nginx secret", () => {
    const component = guide();
    component.role = "nginx";
    expect(component.envEditorCommand).toBe("");
    expect(component.envTemplate).toBe("");
    expect(component.generateCommand).toBe("");
    expect(component.nginxEditorCommand).not.toBe("");
    component.role = "erp";
    expect(component.envEditorCommand).not.toBe("");
    expect(component.nginxEditorCommand).toBe("");
    expect(component.nginxTemplate).toBe("");
  });

  it("creates restricted files and refuses to replace existing contents", () => {
    const { root, run } = workspace();
    const component = guide(root);
    run(component.directoryCommand);
    expect(statSync(component.paths.directory).mode & 0o777).toBe(0o700);
    for (const [file, command] of [[component.paths.env, component.envEditorCommand], [component.paths.secret, component.nginxEditorCommand]]) {
      run(command);
      expect(statSync(file).mode & 0o777).toBe(0o600);
      writeFileSync(file, "existing synthetic configuration\n");
      expect(() => run(command)).toThrow();
      expect(readFileSync(file, "utf8")).toBe("existing synthetic configuration\n");
    }
  });

  it("refuses a symlink destination or private directory without writing its target", () => {
    const { root, run } = workspace();
    const component = guide(root);
    run(component.directoryCommand);
    const target = join(root, "untouched");
    symlinkSync(target, component.paths.env);
    expect(() => run(component.envEditorCommand)).toThrow();
    expect(existsSync(target)).toBe(false);
    rmSync(component.paths.directory, { recursive: true });
    mkdirSync(target);
    symlinkSync(target, component.paths.directory);
    expect(() => run(component.envEditorCommand)).toThrow();
    expect(existsSync(join(target, "proxy.env"))).toBe(false);
  });

  it("selects the current command for manual copying when clipboard access is unavailable", async () => {
    const component = guide();
    Reflect.deleteProperty(navigator, "clipboard");
    const output = document.createElement("textarea");
    document.body.append(output);
    try {
      await component.copy("env-editor", output);
      expect(output.value).toBe(component.envEditorCommand);
      expect(output.selectionEnd).toBe(output.value.length);
      expect(component.feedback()).toContain("Ctrl+C");
    } finally { output.remove(); }
  });
});
