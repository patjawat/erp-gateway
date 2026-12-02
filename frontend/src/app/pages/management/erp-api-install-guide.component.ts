import { DOCUMENT } from "@angular/common";
import { Component, Input, OnDestroy, computed, inject, signal } from "@angular/core";
import { GatewayApi } from "../../core/api.service";
import { errorMessage } from "./management.models";
import { buildErpApiConfig, defaultErpApiConfigDraft } from "./erp-api-config";
import { ErpApiPrivateGuideComponent } from "./erp-api-private-guide.component";
import { buildProxyPeerCommand } from "./erp-api-proxy-peer-command";
import {
  buildErpApiInstall,
  defaultErpApiInstallDraft,
  trustedProxyEnvLine,
  type ErpApiInstallDraft,
  type GatewayClientTrust,
} from "./erp-api-install";

let installSequence = 0;
type CopyKind = "script" | "env" | "compose" | "checks" | "peer" | "peerEnv" | "dockerPeer";
interface ProxyPeerResult {
  hospital_code: string;
  api_url: string;
  peer_ip: string;
  peer_cidr: string;
}
const proxyRouteFields = ["domain", "backendHost", "backendScheme", "erpPort"] as const;

@Component({
  selector: "gw-erp-api-install-guide",
  standalone: true,
  imports: [ErpApiPrivateGuideComponent],
  templateUrl: "./erp-api-install-guide.component.html",
  styles: [`
    :host { display: block; min-width: 0; margin-block: 24px; border-top: 1px solid var(--border); padding-top: 20px; }
    p { max-width: 75ch; color: var(--muted); overflow-wrap: anywhere; }
    .install-fields { margin-block: 16px; }
    .output-heading { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 12px; margin-block: 16px 8px; }
    .output-heading label { font-weight: 600; }
    .install-output { display: block; width: 100%; min-width: 0; max-width: 100%; min-height: 20rem; padding: 12px; border: 1px solid var(--border); border-radius: 8px; resize: vertical; overflow: auto; white-space: pre; font: 12px/1.75 ui-monospace, monospace; background: var(--bg); color: var(--text); }
    .fragment-output { min-height: 12rem; }
    details { margin-top: 16px; border-top: 1px solid var(--border); padding-top: 8px; }
    summary { min-height: 44px; padding-block: 10px; color: var(--accent); font-weight: 600; cursor: pointer; }
    summary:focus-visible { outline: 3px solid var(--focus); outline-offset: 3px; }
    .feedback { color: var(--accent); }
    .feedback:empty { display: none; }
    .requirements { padding-left: 24px; }
    .requirements li { margin-block: 6px; overflow-wrap: anywhere; }
    code { overflow-wrap: anywhere; }
    .peer-steps { max-width: 75ch; margin-block: 8px 12px; padding-inline-start: 24px; list-style: decimal; }
    .peer-steps li { margin-block: 6px; }
    .peer-command { min-height: 8rem; }
    .peer-input { margin-top: 12px; }
    .peer-single-line { min-height: 3rem; resize: vertical; }
    .creation-method { display: flex; flex-wrap: wrap; gap: 12px 24px; border: 0; margin: 16px 0; padding: 0; }
    .creation-method legend { margin-bottom: 8px; font-weight: 600; }
    .creation-method label { display: flex; align-items: center; gap: 8px; min-height: 44px; cursor: pointer; }
    .creation-method input { accent-color: var(--accent); }
    .creation-method input:focus-visible { outline: 3px solid var(--focus); outline-offset: 3px; }
  `],
})
export class ErpApiInstallGuideComponent implements OnDestroy {
  private readonly api = inject(GatewayApi);
  private destroyed = false;
  private peerRevision = 0;
  private readonly origin = inject(DOCUMENT).location?.origin ?? "";
  private readonly currentConfig = signal(buildErpApiConfig({ ...defaultErpApiConfigDraft(), domain: "" }));
  private readonly currentTrust = signal<GatewayClientTrust | null>(null);
  private readonly currentFingerprint = signal("");
  private readonly currentBusy = signal(false);
  readonly currentConfiguration = this.currentConfig.asReadonly();
  @Input({ required: true }) set config(value: ReturnType<typeof buildErpApiConfig>) {
    const previous = this.currentConfig().values;
    if (proxyRouteFields.some((field) => previous[field] !== value.values[field])) {
      this.invalidatePeer();
      this.draft.update((draft) => ({ ...draft, trustedProxyCidrs: "" }));
    }
    this.currentConfig.set(value);
    this.feedback.set("");
  }
  @Input() set trust(value: GatewayClientTrust | null) {
    this.currentTrust.set(value);
    this.feedback.set("");
  }
  @Input() set fingerprint(value: string) {
    this.currentFingerprint.set(value);
    this.feedback.set("");
  }
  @Input() set busy(value: boolean) {
    this.currentBusy.set(value);
    this.feedback.set("");
  }
  get busy(): boolean { return this.currentBusy(); }
  readonly controlPrefix = `erp-api-install-${++installSequence}`;
  readonly draft = signal(defaultErpApiInstallDraft());
  readonly method = signal<"manual" | "script">("manual");
  readonly generated = computed(() => buildErpApiInstall(this.currentConfig(), this.draft(), this.currentTrust(), this.currentFingerprint()));
  readonly feedback = signal("");
  readonly peerChecking = signal(false);
  readonly peerError = signal("");
  readonly peerEnvLine = computed(() => trustedProxyEnvLine(this.draft().trustedProxyCidrs));
  readonly hasSecureOrigin = this.origin.startsWith("https://");
  readonly dockerPeerCommand = computed(() => {
    const { deployment, role } = this.draft();
    return deployment === "host-nginx" && role === "combined"
      ? String.raw`docker inspect -f '{{range .NetworkSettings.Networks}}{{if .Gateway}}{{printf "%s/32\n" .Gateway}}{{end}}{{end}}' demo`
      : "";
  });
  readonly peerRequest = computed(() => {
    const config = this.currentConfig();
    const draft = this.draft();
    if (draft.role === "nginx" || config.errors.domain || !/^\d{5}$/.test(draft.hospitalCode)) return null;
    return { hospital_code: draft.hospitalCode, expected_domain: config.values.domain };
  });
  readonly peerCommand = computed(() => {
    const request = this.peerRequest();
    return request ? buildProxyPeerCommand(this.origin, request.expected_domain, request.hospital_code) : "";
  });
  readonly targetDescription = computed(() => this.draft().deployment === "compose-api"
    ? "เครื่องชุดติดตั้ง erp-production ที่มี docker-compose.yml"
    : this.draft().role === "combined" ? "เครื่องที่มีทั้ง Nginx และ ERP"
    : this.draft().role === "erp" ? "เครื่อง ERP" : "เครื่อง Nginx");
  readonly generalErrors = computed(() => {
    const errors = this.generated().errors;
    return [errors.config, errors.trust, errors.fingerprint, errors.transport].filter((value): value is string => !!value);
  });

  selectMethod(method: "manual" | "script"): void {
    this.method.set(method);
    this.feedback.set("");
  }

  textInput(field: "hospitalCode" | "trustedProxyCidrs", event: Event): void {
    const input = event.target as HTMLInputElement;
    const value = field === "trustedProxyCidrs"
      ? input.value.trim().replace(/^ERP_API_TRUSTED_PROXY_CIDRS\s*=\s*/, "")
      : input.value;
    if (value !== input.value) input.value = value;
    this.setField(field, value);
  }

  deploymentInput(event: Event): void {
    const deployment = (event.target as HTMLSelectElement).value;
    if (deployment !== "host-nginx" && deployment !== "compose-api") return;
    if (deployment !== this.draft().deployment) this.invalidatePeer();
    this.draft.update((draft) => ({
      ...draft, deployment, role: "combined",
      trustedProxyCidrs: deployment === draft.deployment ? draft.trustedProxyCidrs : "",
    }));
    this.feedback.set("");
  }

  roleInput(event: Event): void {
    const role = (event.target as HTMLSelectElement).value;
    if (role === "combined" || role === "erp" || role === "nginx") this.setField("role", role);
  }

  setField<K extends keyof ErpApiInstallDraft>(key: K, value: ErpApiInstallDraft[K]): void {
    if ((key === "hospitalCode" || key === "role" || key === "trustedProxyCidrs") && this.draft()[key] !== value) {
      this.invalidatePeer();
    }
    this.draft.update((draft) => ({
      ...draft, [key]: value,
      ...(key === "hospitalCode" && value !== draft.hospitalCode ? { trustedProxyCidrs: "" } : {}),
    }));
    this.feedback.set("");
  }

  private invalidatePeer(): void {
    this.peerRevision++;
    this.peerError.set("");
  }

  async detectPeer(): Promise<void> {
    const request = this.peerRequest();
    if (this.destroyed || this.hasSecureOrigin || this.peerChecking() || !request || !this.api.authenticated()) return;
    const revision = this.peerRevision;
    const isCurrent = () => !this.destroyed && this.api.authenticated() && revision === this.peerRevision;
    this.peerChecking.set(true);
    this.peerError.set("");
    try {
      const result = await this.api.post<ProxyPeerResult>("hospitals/proxy-peer", request);
      if (!isCurrent()) return;
      const url = new URL(result.api_url);
      const bits = typeof result.peer_ip === "string" && result.peer_ip.includes(":") ? 128 : 32;
      if (result.hospital_code !== request.hospital_code || url.hostname !== request.expected_domain
        || typeof result.peer_ip !== "string" || result.peer_ip.length > 45
        || result.peer_cidr !== result.peer_ip + "/" + bits || !trustedProxyEnvLine(result.peer_cidr)) {
        this.peerError.set("ผลตรวจไม่ตรงกับหน่วยงานหรือ IP ที่คาดไว้ กรุณาตรวจใหม่");
        return;
      }
      this.setField("trustedProxyCidrs", result.peer_cidr);
    } catch (error) {
      if (isCurrent()) this.peerError.set(errorMessage(error));
    } finally {
      if (!this.destroyed) this.peerChecking.set(false);
    }
  }

  private copyValue(kind: CopyKind): string {
    if (kind === "peer") return this.peerCommand();
    if (kind === "peerEnv") return this.draft().role === "nginx" ? "" : this.peerEnvLine();
    if (kind === "dockerPeer") return this.dockerPeerCommand();
    return this.busy ? "" : this.generated()[kind];
  }

  async copy(kind: CopyKind, output: HTMLTextAreaElement): Promise<void> {
    const value = this.copyValue(kind);
    if (this.destroyed || !this.api.authenticated() || !value) return;
    output.value = value;
    this.feedback.set("");
    try {
      await navigator.clipboard.writeText(value);
      if (this.destroyed || !this.api.authenticated() || value !== this.copyValue(kind)) return;
      const message: Record<CopyKind, string> = {
        script: "คัดลอกสคริปต์แล้ว วางใน Terminal ของเครื่องที่ระบุและตรวจผลก่อนเปิดใช้งาน",
        env: "คัดลอกค่า .env แล้ว นำไปเพิ่มในไฟล์เดิมตามคำแนะนำ",
        compose: "คัดลอกส่วนของ Compose แล้ว นำไปปรับ service เดิมตามคำแนะนำ",
        checks: "คัดลอกคำสั่งตรวจแล้ว รันบนเครื่องหรือ container ที่ระบุ",
        peer: "คัดลอกคำสั่งตรวจ IP แล้ว วางใน Terminal เพื่อรับบรรทัด .env",
        peerEnv: "คัดลอกบรรทัดแล้ว วางใน .env ของ ERP",
        dockerPeer: "คัดลอกคำสั่ง Docker แล้ว รันบนเครื่อง ERP",
      };
      this.feedback.set(message[kind]);
    } catch {
      if (this.destroyed || !this.api.authenticated() || value !== this.copyValue(kind)) return;
      const details = output.closest("details");
      if (details) details.open = true;
      output.focus();
      output.select();
      this.feedback.set("เลือกข้อความแล้ว กด ⌘C บน Mac หรือ Ctrl+C เพื่อคัดลอก");
    }
  }

  ngOnDestroy(): void {
    this.destroyed = true;
  }
}
