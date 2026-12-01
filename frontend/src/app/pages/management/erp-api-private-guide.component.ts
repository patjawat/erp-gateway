import { Component, Input, signal } from "@angular/core";
import type { buildErpApiConfig } from "./erp-api-config";
import { buildErpApiProxySecretFile } from "./erp-api-install";

type PrivateRole = "combined" | "erp" | "nginx";
type PrivateCopyKind = "generate" | "env-editor" | "env-template" | "nginx" | "permissions";

let privateGuideSequence = 0;

function quote(value: string): string {
  return "'" + value.replace(/'/g, "'\\''") + "'";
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
    details { margin-top: 12px; }
    summary { min-height: 44px; padding-block: 10px; color: var(--accent); font-weight: 600; cursor: pointer; }
    summary:focus-visible { outline: 3px solid var(--focus); outline-offset: 3px; }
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

  get generated() { return buildErpApiProxySecretFile(this.currentConfig, this.role); }
  get pathError(): string { return this.generated.error; }
  get paths() { return this.generated.paths; }
  get generateCommand(): string { return this.pathError || !this.showERP ? "" : "openssl rand -hex 32"; }
  get envEditorCommand(): string {
    if (this.pathError || !this.showERP) return "";
    const file = quote(this.paths.mainEnv);
    return "[ -f " + file + " ] && [ ! -L " + file + " ] && nano " + file;
  }
  get envTemplate(): string {
    return this.pathError || !this.showERP ? "" : "ERP_API_PROXY_SECRET=<ใส่ secret เพียงครั้งเดียวใน .env>";
  }
  get nginxCommand(): string { return this.generated.script; }
  get permissionsCommand(): string {
    return this.pathError || !this.showNginx ? "" : "ls -ld " + quote(this.paths.directory) + "\nls -l " + quote(this.paths.secret);
  }

  private copyValue(kind: PrivateCopyKind): string {
    switch (kind) {
      case "generate": return this.generateCommand;
      case "env-editor": return this.envEditorCommand;
      case "env-template": return this.envTemplate;
      case "nginx": return this.nginxCommand;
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
      const details = output.closest("details");
      if (details) details.open = true;
      output.focus();
      output.select();
      output.setSelectionRange(0, value.length);
      this.feedback.set("เลือกข้อความไว้แล้ว กด ⌘C หรือ Ctrl+C เพื่อคัดลอก");
    }
  }
}
