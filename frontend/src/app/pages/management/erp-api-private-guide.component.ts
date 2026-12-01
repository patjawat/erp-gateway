import { Component, Input, signal } from "@angular/core";
import type { buildErpApiConfig } from "./erp-api-config";

type PrivateRole = "combined" | "erp" | "nginx";
type PrivateCopyKind = "directory" | "generate" | "env-editor" | "env-template" | "nginx-editor" | "nginx-template" | "permissions";
type PrivatePaths = { root: string; directory: string; env: string; secret: string };

let privateGuideSequence = 0;

function absolutePath(value: unknown): value is string {
  return typeof value === "string" && value.length <= 1024
    && /^\/[a-z0-9_.-]+(?:\/[a-z0-9_.-]+)*$/i.test(value)
    && value.split("/").every((part) => part !== "." && part !== "..");
}

function quote(value: string): string {
  return "'" + value.replace(/'/g, "'\\''") + "'";
}

function overlaps(left: string, right: string): boolean {
  return left === right || left.startsWith(right + "/") || right.startsWith(left + "/");
}

@Component({
  selector: "gw-erp-api-private-guide",
  standalone: true,
  templateUrl: "./erp-api-private-guide.component.html",
  styles: [`
    :host { display: block; min-width: 0; margin-block: 20px; }
    h4 { margin: 0 0 8px; font-size: 16px; }
    p { max-width: 75ch; color: var(--muted); overflow-wrap: anywhere; }
    ol { margin: 16px 0 0; padding-left: 24px; display: grid; gap: 20px; list-style: decimal outside; }
    li { min-width: 0; }
    li > strong { display: block; margin-bottom: 6px; }
    code { overflow-wrap: anywhere; }
    .command-heading { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 10px; margin: 12px 0 6px; }
    .command-heading label { min-width: 0; font-weight: 600; color: var(--text); overflow-wrap: anywhere; }
    .manual-command { display: block; width: 100%; min-width: 0; max-width: 100%; padding: 10px 12px; border: 1px solid var(--border); border-radius: 8px; resize: vertical; background: var(--bg); color: var(--text); font: 12px/1.75 ui-monospace, monospace; white-space: pre-wrap; overflow-wrap: anywhere; }
    .feedback { color: var(--accent); margin-bottom: 0; }
    .feedback:empty { display: none; }
    .field-error { color: var(--danger); }
  `],
})
export class ErpApiPrivateGuideComponent {
  private currentConfig: ReturnType<typeof buildErpApiConfig> | undefined;
  private currentRole: PrivateRole = "combined";
  readonly controlPrefix = "erp-api-private-" + ++privateGuideSequence;
  readonly feedback = signal("");

  @Input({ required: true }) set config(value: ReturnType<typeof buildErpApiConfig>) {
    this.currentConfig = value;
    this.feedback.set("");
  }
  @Input() set role(value: PrivateRole) {
    this.currentRole = value;
    this.feedback.set("");
  }
  get role(): PrivateRole { return this.currentRole; }
  get showERP(): boolean { return this.role !== "nginx"; }
  get showNginx(): boolean { return this.role !== "erp"; }

  get pathError(): string {
    const config = this.currentConfig;
    if (!config || config.errors.rootPath || config.errors.secretPath ||
      !absolutePath(config.values.rootPath) || !absolutePath(config.values.secretPath)) {
      return "ระบุโฟลเดอร์หน่วยงานและพาธ proxy-secret.conf ให้เป็นพาธเต็มที่ถูกต้องก่อนสร้างไฟล์";
    }
    const paths = this.paths;
    if (!absolutePath(paths.directory) || paths.env === paths.secret) {
      return "เลือกโฟลเดอร์ private ใต้พาธเต็ม ไม่ใช้ / และให้ proxy.env กับไฟล์ Nginx เป็นคนละไฟล์";
    }
    const reserved = [
      paths.root + "/.env", config.values.caPath, config.values.certificatePath, config.values.certificateKeyPath,
    ].filter((value): value is string => typeof value === "string" && value.length > 0);
    if (reserved.some((path) => overlaps(paths.env, path) || overlaps(paths.secret, path)
      || path === paths.directory || path.startsWith(paths.directory + "/"))) {
      return "แยกโฟลเดอร์ private ออกจาก .env, CA และใบรับรอง/กุญแจ HTTPS เดิม";
    }
    return "";
  }

  get paths(): PrivatePaths {
    const root = this.currentConfig?.values.rootPath || "";
    const secret = this.currentConfig?.values.secretPath || "";
    const directory = secret.slice(0, secret.lastIndexOf("/"));
    return { root, directory, env: directory + "/proxy.env", secret };
  }

  get directoryCommand(): string {
    return this.pathError ? "" : "(umask 077 && mkdir -m 700 " + quote(this.paths.directory) + ")";
  }
  get generateCommand(): string { return this.pathError || !this.showERP ? "" : "openssl rand -hex 32"; }
  get envEditorCommand(): string { return this.editorCommand(this.paths.env, this.showERP); }
  get nginxEditorCommand(): string { return this.editorCommand(this.paths.secret, this.showNginx); }
  get envTemplate(): string {
    return this.pathError || !this.showERP ? "" : "ERP_API_PROXY_SECRET=<ใส่ proxy secret ค่าเดิมหรือที่สร้างบนเซิร์ฟเวอร์>";
  }
  get nginxTemplate(): string {
    return this.pathError || !this.showNginx ? "" : 'proxy_set_header X-ERP-Proxy-Secret "<ใส่ proxy secret ค่าเดียวกับ ERP>";';
  }
  get permissionsCommand(): string {
    return this.pathError ? "" : "ls -ld " + quote(this.paths.directory) + "\nls -l " + quote(this.paths.directory);
  }

  private editorCommand(file: string, applicable: boolean): string {
    if (this.pathError || !applicable) return "";
    const directory = quote(this.paths.directory);
    const destination = quote(file);
    return "(umask 077; set -C; command -v nano >/dev/null && [ -d " + directory + " ] && [ ! -L " + directory +
      " ] && [ ! -e " + destination + " ] && [ ! -L " + destination + " ] && : > " +
      destination + " && nano " + destination + ")";
  }

  private copyValue(kind: PrivateCopyKind): string {
    switch (kind) {
      case "directory": return this.directoryCommand;
      case "generate": return this.generateCommand;
      case "env-editor": return this.envEditorCommand;
      case "env-template": return this.envTemplate;
      case "nginx-editor": return this.nginxEditorCommand;
      case "nginx-template": return this.nginxTemplate;
      case "permissions": return this.permissionsCommand;
    }
  }

  async copy(kind: PrivateCopyKind, output: HTMLTextAreaElement): Promise<void> {
    const value = this.copyValue(kind);
    if (!value) return;
    output.value = value;
    try {
      if (!navigator.clipboard?.writeText) throw new Error("Clipboard unavailable");
      await navigator.clipboard.writeText(value);
      if (this.copyValue(kind) === value) this.feedback.set("คัดลอกข้อความแล้ว");
    } catch {
      if (this.copyValue(kind) !== value) return;
      output.focus();
      output.select();
      output.setSelectionRange(0, value.length);
      this.feedback.set("เลือกข้อความไว้แล้ว กด ⌘C หรือ Ctrl+C เพื่อคัดลอก");
    }
  }
}
