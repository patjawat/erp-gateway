import { Component, Input, OnDestroy, computed, effect, inject, signal, untracked } from "@angular/core";
import { GatewayApi } from "../../core/api.service";
import { errorMessage, type ProxyPeerResponse } from "./management.models";
import { buildErpApiConfig, defaultErpApiConfigDraft } from "./erp-api-config";
import { ErpApiPrivateGuideComponent } from "./erp-api-private-guide.component";
import {
  buildErpApiInstall,
  defaultErpApiInstallDraft,
  type ErpApiInstallDraft,
  type GatewayClientTrust,
} from "./erp-api-install";

let installSequence = 0;
type CopyKind = "script" | "env" | "compose" | "checks";
interface PeerRequest {
  key: string;
  hospitalCode: string;
  domain: string;
}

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
    .discovery-action { justify-self: start; }
    .peer-status { font-weight: 400; margin: 0; }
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
  private peerTimer: ReturnType<typeof setTimeout> | null = null;
  private peerRevision = 0;
  private peerInFlight = false;
  private discoveryKey: string | null = null;
  private queuedPeer: { request: PeerRequest; revision: number } | null = null;
  private readonly currentConfig = signal(buildErpApiConfig({ ...defaultErpApiConfigDraft(), domain: "" }));
  private readonly currentTrust = signal<GatewayClientTrust | null>(null);
  private readonly currentFingerprint = signal("");
  private readonly currentBusy = signal(false);
  readonly currentConfiguration = this.currentConfig.asReadonly();
  @Input({ required: true }) set config(value: ReturnType<typeof buildErpApiConfig>) {
    this.currentConfig.set(value);
    this.feedback.set("");
    this.scheduleDiscovery();
  }
  @Input() set trust(value: GatewayClientTrust | null) {
    this.currentTrust.set(value);
    this.feedback.set("");
    this.scheduleDiscovery();
  }
  @Input() set fingerprint(value: string) {
    this.currentFingerprint.set(value);
    this.feedback.set("");
    this.scheduleDiscovery();
  }
  @Input() set busy(value: boolean) {
    this.currentBusy.set(value);
    this.feedback.set("");
    this.scheduleDiscovery();
  }
  get busy(): boolean { return this.currentBusy(); }
  readonly controlPrefix = `erp-api-install-${++installSequence}`;
  readonly draft = signal(defaultErpApiInstallDraft());
  readonly method = signal<"manual" | "script">("manual");
  readonly generated = computed(() => buildErpApiInstall(this.currentConfig(), this.draft(), this.currentTrust(), this.currentFingerprint()));
  readonly feedback = signal("");
  readonly peerLoading = signal(false);
  readonly peerError = signal("");
  readonly detectedPeer = signal<ProxyPeerResponse | null>(null);
  readonly observedPeers = signal<string[]>([]);
  readonly canDiscover = computed(() => this.peerRequest() !== null);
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
    this.scheduleDiscovery();
  }

  constructor() {
    effect(() => {
      this.api.authenticated();
      untracked(() => this.scheduleDiscovery());
    });
  }

  textInput(field: "hospitalCode" | "erpCaPath", event: Event): void {
    this.setField(field, (event.target as HTMLInputElement).value);
  }

  deploymentInput(event: Event): void {
    const deployment = (event.target as HTMLSelectElement).value;
    if (deployment !== "host-nginx" && deployment !== "compose-api") return;
    this.draft.update((draft) => ({
      ...draft, deployment, role: "combined",
      erpCaPath: deployment === "compose-api"
        ? "/etc/erp-api/ca/gateway-client-ca.crt.pem"
        : "/etc/erp-api/gateway-client-ca.crt.pem",
    }));
    this.feedback.set("");
    this.scheduleDiscovery();
  }

  roleInput(event: Event): void {
    const role = (event.target as HTMLSelectElement).value;
    if (role === "combined" || role === "erp" || role === "nginx") this.setField("role", role);
  }

  setField<K extends keyof ErpApiInstallDraft>(key: K, value: ErpApiInstallDraft[K]): void {
    this.draft.update((draft) => ({ ...draft, [key]: value }));
    this.feedback.set("");
    this.scheduleDiscovery();
  }

  private peerRequest(): PeerRequest | null {
    const config = this.currentConfig();
    const draft = this.draft();
    if (this.destroyed || this.currentBusy() || !this.api.authenticated() || draft.role === "nginx"
      || !/^\d{5}$/.test(draft.hospitalCode) || !/^[a-f0-9]{64}$/i.test(this.currentFingerprint())
      || !config.config || Object.keys(config.errors).length) return null;
    return {
      key: JSON.stringify([draft.hospitalCode, draft.deployment, draft.role, draft.erpCaPath,
        config.values, this.currentFingerprint(), this.currentTrust()?.ca_fingerprint || ""]),
      hospitalCode: draft.hospitalCode,
      domain: config.values.domain,
    };
  }

  private scheduleDiscovery(): void {
    const request = this.peerRequest();
    if ((request?.key || null) === this.discoveryKey) return;
    this.discoveryKey = request?.key || null;
    const revision = ++this.peerRevision;
    if (this.peerTimer !== null) clearTimeout(this.peerTimer);
    this.peerTimer = null;
    this.queuedPeer = null;
    this.detectedPeer.set(null);
    this.observedPeers.set([]);
    this.draft.update((draft) => draft.trustedProxyCidrs ? { ...draft, trustedProxyCidrs: "" } : draft);
    this.peerError.set("");
    this.peerLoading.set(request !== null);
    if (request) this.peerTimer = setTimeout(() => {
      this.peerTimer = null;
      void this.discoverPeer(request, revision);
    }, 350);
  }

  retryDiscovery(): void {
    const request = this.peerRequest();
    if (!request || this.peerInFlight) return;
    if (this.peerTimer !== null) clearTimeout(this.peerTimer);
    this.peerTimer = null;
    this.peerError.set("");
    void this.discoverPeer(request, ++this.peerRevision);
  }

  private currentPeerRequest(request: PeerRequest, revision: number): boolean {
    return !this.destroyed && this.api.authenticated() && revision === this.peerRevision
      && request.key === this.discoveryKey && this.peerRequest()?.key === request.key;
  }

  private async discoverPeer(request: PeerRequest, revision: number): Promise<void> {
    if (!this.currentPeerRequest(request, revision)) return;
    if (this.peerInFlight) {
      this.queuedPeer = { request, revision };
      return;
    }
    this.peerInFlight = true;
    this.peerLoading.set(true);
    try {
      const result = await this.api.post<ProxyPeerResponse>("hospitals/proxy-peer", {
        hospital_code: request.hospitalCode, expected_domain: request.domain,
      });
      if (!this.currentPeerRequest(request, revision)) return;
      const url = new URL(result.api_url);
      const bits = typeof result.peer_ip === "string" && result.peer_ip.includes(":") ? 128 : 32;
      if (result.hospital_code !== request.hospitalCode || url.hostname.toLowerCase() !== request.domain
        || typeof result.peer_ip !== "string" || result.peer_ip.length > 45
        || result.peer_cidr !== result.peer_ip + "/" + bits) {
        throw new Error("ผลตรวจไม่ตรงกับหน่วยงานหรือเส้นทางปัจจุบัน กรุณาตรวจใหม่");
      }
      const peers = this.observedPeers();
      if (!peers.includes(result.peer_cidr) && peers.length >= 32) throw new Error("ตรวจพบ proxy เกิน 32 ต้นทาง กรุณาตรวจโครงข่ายก่อนตั้งค่า");
      const next = peers.includes(result.peer_cidr) ? peers : [...peers, result.peer_cidr];
      const candidate = buildErpApiInstall(this.currentConfig(), { ...this.draft(), trustedProxyCidrs: next.join(",") }, this.currentTrust(), this.currentFingerprint());
      if (candidate.errors.trustedProxyCidrs) throw new Error("รูปแบบ IP ที่ ERP รายงานไม่ถูกต้อง กรุณาตรวจใหม่");
      this.detectedPeer.set(result);
      this.observedPeers.set(next);
      this.draft.update((draft) => ({ ...draft, trustedProxyCidrs: next.join(",") }));
      this.peerError.set("");
      this.feedback.set("");
    } catch (error) {
      if (this.currentPeerRequest(request, revision)) this.peerError.set(errorMessage(error));
    } finally {
      this.peerInFlight = false;
      if (this.currentPeerRequest(request, revision)) this.peerLoading.set(false);
      const queued = this.queuedPeer;
      this.queuedPeer = null;
      if (queued && this.currentPeerRequest(queued.request, queued.revision)) void this.discoverPeer(queued.request, queued.revision);
    }
  }

  async copy(kind: CopyKind, output: HTMLTextAreaElement): Promise<void> {
    const value = this.busy ? "" : this.generated()[kind];
    if (this.destroyed || !this.api.authenticated() || !value) return;
    output.value = value;
    this.feedback.set("");
    try {
      await navigator.clipboard.writeText(value);
      if (this.destroyed || this.busy || value !== this.generated()[kind]) return;
      const message: Record<CopyKind, string> = {
        script: "คัดลอกสคริปต์แล้ว วางใน Terminal ของเครื่องที่ระบุและตรวจผลก่อนเปิดใช้งาน",
        env: "คัดลอกค่า .env แล้ว นำไปเพิ่มในไฟล์เดิมตามคำแนะนำ",
        compose: "คัดลอกส่วนของ Compose แล้ว นำไปปรับ service เดิมตามคำแนะนำ",
        checks: "คัดลอกคำสั่งตรวจแล้ว รันบนเครื่องหรือ container ที่ระบุ",
      };
      this.feedback.set(message[kind]);
    } catch {
      if (this.destroyed || this.busy || value !== this.generated()[kind]) return;
      output.focus();
      output.select();
      this.feedback.set("เลือกข้อความแล้ว กด ⌘C บน Mac หรือ Ctrl+C เพื่อคัดลอก");
    }
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    this.peerRevision++;
    if (this.peerTimer !== null) clearTimeout(this.peerTimer);
    this.queuedPeer = null;
  }
}
