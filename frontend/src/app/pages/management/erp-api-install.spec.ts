import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildErpApiConfig, defaultErpApiConfigDraft, type ErpApiConfigDraft } from "./erp-api-config";
import { buildErpApiInstall, defaultErpApiInstallDraft, type ErpApiInstallDraft, type GatewayClientTrust } from "./erp-api-install";

let fixtureRoot: string;
let trust: GatewayClientTrust;
let intermediateTrust: GatewayClientTrust;
let pin: string;
let intermediatePin: string;
const sandboxes: string[] = [];
const rtkBinary = process.env.PATH!.split(":").map((path) => join(path, "rtk")).find(existsSync)!;

function openssl(args: string[]): Buffer {
  return execFileSync("rtk", ["proxy", "openssl", ...args], { stdio: ["pipe", "pipe", "pipe"] });
}

function identity(directory: string, withIntermediate = false): { trust: GatewayClientTrust; pin: string } {
  mkdirSync(directory);
  const ca = join(directory, "root.pem");
  const caKey = join(directory, "root.key");
  openssl(["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-days", "2",
    "-subj", "/CN=Fixture Root", "-addext", "basicConstraints=critical,CA:TRUE", "-addext", "keyUsage=critical,keyCertSign,cRLSign",
    "-keyout", caKey, "-out", ca]);
  let issuer = ca;
  let issuerKey = caKey;
  let intermediate = "";
  if (withIntermediate) {
    issuer = join(directory, "intermediate.pem");
    issuerKey = join(directory, "intermediate.key");
    const request = join(directory, "intermediate.csr");
    const extensions = join(directory, "intermediate.ext");
    writeFileSync(extensions, "basicConstraints=critical,CA:TRUE,pathlen:0\nkeyUsage=critical,keyCertSign,cRLSign\n");
    openssl(["req", "-new", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-subj", "/CN=Fixture Intermediate", "-keyout", issuerKey, "-out", request]);
    openssl(["x509", "-req", "-in", request, "-CA", ca, "-CAkey", caKey, "-CAcreateserial", "-days", "1", "-extfile", extensions, "-out", issuer]);
    intermediate = readFileSync(issuer, "utf8");
  }
  const client = join(directory, "client.pem");
  const request = join(directory, "client.csr");
  const key = join(directory, "client.key");
  const extensions = join(directory, "client.ext");
  writeFileSync(extensions, "basicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature\nextendedKeyUsage=clientAuth\n");
  openssl(["req", "-new", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-subj", "/CN=Fixture Gateway", "-keyout", key, "-out", request]);
  openssl(["x509", "-req", "-in", request, "-CA", issuer, "-CAkey", issuerKey, "-CAcreateserial", "-days", "1", "-extfile", extensions, "-out", client]);
  const publicKey = openssl(["x509", "-in", client, "-pubkey", "-noout"]);
  const spki = execFileSync("rtk", ["proxy", "openssl", "pkey", "-pubin", "-outform", "DER"], { input: publicKey });
  return {
    trust: {
      status: "ready", message: "",
      ca_pem: readFileSync(ca, "utf8"), client_pem: readFileSync(client, "utf8"),
      intermediates_pem: intermediate,
      ca_fingerprint: createHash("sha256").update(openssl(["x509", "-in", ca, "-outform", "DER"])).digest("hex"),
    },
    pin: createHash("sha256").update(spki).digest("hex"),
  };
}

function sandbox(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "erp-install-script-")));
  sandboxes.push(root);
  return root;
}

function build(root: string, changes: Partial<ErpApiInstallDraft> = {}, configChanges: Partial<ErpApiConfigDraft> = {}, activeTrust = trust, activePin = pin) {
  const config = buildErpApiConfig({ ...defaultErpApiConfigDraft(), rootPath: root, ...configChanges });
  const draft = { ...defaultErpApiInstallDraft(), hospitalCode: "00123", trustedProxyCidrs: "172.18.0.1/32", ...changes };
  return buildErpApiInstall(config, draft, activeTrust, activePin);
}

function run(script: string, env: NodeJS.ProcessEnv = process.env) {
  return spawnSync(rtkBinary, ["proxy", "sh"], { input: script, encoding: "utf8", env });
}

function runAsync(script: string, env: NodeJS.ProcessEnv) {
  return new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve, reject) => {
    const child = spawn(rtkBinary, ["proxy", "sh"], { env });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (data) => { stdout += data; });
    child.stderr.on("data", (data) => { stderr += data; });
    child.on("error", reject);
    child.on("close", (status) => { resolve({ status, stdout, stderr }); });
    child.stdin.end(script);
  });
}

function runWithSecret(script: string, secret: string) {
  const scriptFile = join(sandbox(), "install.sh");
  writeFileSync(scriptFile, script);
  const python = [
    "import fcntl, json, os, pty, select, subprocess, sys, termios, time",
    "master, slave = pty.openpty()",
    "def session():",
    "    os.setsid()",
    "    fcntl.ioctl(slave, termios.TIOCSCTTY, 0)",
    "process = subprocess.Popen(['sh', sys.argv[1]], stdin=slave, stdout=slave, stderr=slave, preexec_fn=session)",
    "os.close(slave)",
    "output = b''",
    "sent = False",
    "deadline = time.monotonic() + 15",
    "while time.monotonic() < deadline:",
    "    ready, _, _ = select.select([master], [], [], .1)",
    "    if ready:",
    "        try:",
    "            chunk = os.read(master, 65536)",
    "        except OSError:",
    "            break",
    "        if not chunk:",
    "            break",
    "        output += chunk",
    "        if b'(hidden): ' in output and not sent:",
    "            os.write(master, sys.argv[2].encode() + b'\\n')",
    "            sent = True",
    "    elif process.poll() is not None:",
    "        break",
    "if process.poll() is None:",
    "    process.kill()",
    "status = process.wait()",
    "os.close(master)",
    "print(json.dumps({'status': status, 'output': output.decode(errors='replace'), 'sent': sent}))",
  ].join("\n");
  return JSON.parse(execFileSync("rtk", ["proxy", "python3", "-c", python, scriptFile, secret], { encoding: "utf8" })) as {status: number; output: string; sent: boolean};
}

beforeAll(() => {
  fixtureRoot = realpathSync(mkdtempSync(join(tmpdir(), "erp-install-certs-")));
  ({ trust, pin } = identity(join(fixtureRoot, "direct")));
  ({ trust: intermediateTrust, pin: intermediatePin } = identity(join(fixtureRoot, "intermediate"), true));
});

afterAll(() => {
  for (const root of sandboxes) rmSync(root, { recursive: true, force: true });
  rmSync(fixtureRoot, { recursive: true, force: true });
});

describe("copyable ERP API install scripts", () => {
  it("prepares local files before proxy-peer discovery without clearing existing trusted CIDRs", () => {
    const root = sandbox();
    const original = "DATABASE_URL=keep-me\nERP_API_TRUSTED_PROXY_CIDRS=172.18.0.7/32\n";
    writeFileSync(join(root, ".env"), original);
    for (const trustedProxyCidrs of ["", " \t\n"]) {
      const result = build(root, { trustedProxyCidrs });
      expect(result.errors).toEqual({});
      expect(result.script).not.toBe("");
      expect(result.env).not.toMatch(/^ERP_API_TRUSTED_PROXY_CIDRS=/m);
      expect(result.env).toContain("Gateway will detect the real proxy peer once Nginx and ERP configuration is loaded");
      expect(result.env).toContain("Preserve any existing ERP_API_TRUSTED_PROXY_CIDRS");
      expect(result.checks).toContain("automatic proxy-peer discovery before normal API testing");
    }
    const execution = run(build(root, { trustedProxyCidrs: "" }).script);
    expect(execution.status, execution.stderr).toBe(0);
    expect(existsSync(join(root, "private/proxy.env"))).toBe(true);
    expect(existsSync(join(root, "private/proxy-secret.conf"))).toBe(true);
    expect(existsSync(join(root, "certs/gateway-client-ca.crt.pem"))).toBe(true);
    expect(readFileSync(join(root, ".env"), "utf8")).toBe(original);
  });

  it("includes verified proxy peers while retaining support for existing valid CIDR input", () => {
    const root = sandbox();
    for (const [input, normalized] of [
      ["172.18.0.1/32", "172.18.0.1/32"],
      ["2001:db8::1/128", "2001:db8::1/128"],
      ["172.18.0.1/32, 2001:db8::2/128", "172.18.0.1/32,2001:db8::2/128"],
      ["172.18.0.0/24", "172.18.0.0/24"],
    ]) {
      const result = build(root, { trustedProxyCidrs: input });
      expect(result.errors).toEqual({});
      expect(result.script).not.toBe("");
      expect(result.env).toContain("ERP_API_TRUSTED_PROXY_CIDRS=" + normalized);
      expect(result.env).not.toContain("Gateway will detect the real proxy peer");
    }
  });

  it("creates a matched private pair, readable public CA and literal Nginx candidate; reruns retain them", () => {
    const root = sandbox();
    const result = build(root);
    expect(result.errors).toEqual({});
    const first = run(result.script);
    expect(first.status, first.stderr).toBe(0);
    const privateRoot = join(root, "private");
    const env = readFileSync(join(privateRoot, "proxy.env"), "utf8");
    const secret = /^ERP_API_PROXY_SECRET=([a-f0-9]{64})\n$/.exec(env)![1];
    expect(readFileSync(join(privateRoot, "proxy-secret.conf"), "utf8")).toBe('proxy_set_header X-ERP-Proxy-Secret "' + secret + '";\n');
    expect(first.stdout + first.stderr).not.toContain(secret);
    expect(statSync(privateRoot).mode & 0o777).toBe(0o700);
    expect(statSync(join(privateRoot, "proxy.env")).mode & 0o777).toBe(0o600);
    expect(statSync(join(privateRoot, "proxy-secret.conf")).mode & 0o777).toBe(0o600);
    expect(statSync(join(root, "certs")).mode & 0o777).toBe(0o755);
    expect(statSync(join(root, "certs/gateway-client-ca.crt.pem")).mode & 0o777).toBe(0o644);
    const candidate = readFileSync(join(root, "erp-api.nginx.conf.example"), "utf8");
    expect(candidate).toContain("proxy_set_header Host $host;");
    expect(candidate).toContain("$ssl_client_verify != SUCCESS");
    const modified = statSync(join(privateRoot, "proxy.env")).mtimeMs;
    const retry = run(result.script);
    expect(retry.status, retry.stderr).toBe(0);
    expect(readFileSync(join(privateRoot, "proxy.env"), "utf8")).toBe(env);
    expect(statSync(join(privateRoot, "proxy.env")).mtimeMs).toBe(modified);
    expect(retry.stdout).toContain("Retained:");
  });

  it("installs a complete intermediate/root bundle usable without a separate untrusted-chain parameter", () => {
    const root = sandbox();
    const result = build(root, {}, {}, intermediateTrust, intermediatePin);
    const execution = run(result.script);
    expect(execution.status, execution.stderr).toBe(0);
    const ca = join(root, "certs/gateway-client-ca.crt.pem");
    expect(readFileSync(ca, "utf8").match(/BEGIN CERTIFICATE/g)).toHaveLength(2);
    expect(openssl(["verify", "-purpose", "sslclient", "-CAfile", ca, join(fixtureRoot, "intermediate/client.pem")]).toString()).toContain("OK");
    writeFileSync(ca, intermediateTrust.ca_pem + "\n" + intermediateTrust.intermediates_pem);
    const reordered = run(result.script);
    expect(reordered.status, reordered.stderr).toBe(0);
  });

  it("prompts privately for a shared secret on separate ERP/Nginx servers and creates only role files", () => {
    const secret = "Shared_Administrator_Secret_0123456789";
    const erpRoot = sandbox();
    const nginxRoot = sandbox();
    const erp = build(erpRoot, { role: "erp" });
    const nginx = build(nginxRoot, { role: "nginx" }, {
      backendHost: "10.20.30.40", backendScheme: "https",
      backendTLSName: "erp.internal.example.org", backendCAPath: "/srv/tls/erp-server-ca.pem",
    });
    const erpRun = runWithSecret(erp.script, secret);
    const nginxRun = runWithSecret(nginx.script, secret);
    expect(erpRun.status, erpRun.output).toBe(0);
    expect(nginxRun.status, nginxRun.output).toBe(0);
    expect(erpRun.sent && nginxRun.sent).toBe(true);
    expect(erpRun.output + nginxRun.output).not.toContain(secret);
    expect(readFileSync(join(erpRoot, "private/proxy.env"), "utf8")).toContain(secret);
    expect(readFileSync(join(nginxRoot, "private/proxy-secret.conf"), "utf8")).toContain(secret);
    expect(existsSync(join(erpRoot, "private/proxy-secret.conf"))).toBe(false);
    expect(existsSync(join(erpRoot, "erp-api.nginx.conf.example"))).toBe(false);
    expect(existsSync(join(nginxRoot, "private/proxy.env"))).toBe(false);
    expect(nginx.env).toBe("");
    expect(nginx.compose).toBe("");
    expect(run(erp.script).status).toBe(0);
    expect(run(nginx.script).status).toBe(0);
  }, 15_000);

  it("rejects direct HTTP to separate hosts while allowing a loopback protected-tunnel endpoint", () => {
    expect(build(sandbox(), { role: "nginx" }, { backendHost: "10.20.30.40" }).errors.transport).toBeTruthy();
    expect(build(sandbox(), { role: "nginx" }, { backendHost: "127.0.0.1" }).errors).toEqual({});
  });

  it("uses existing compose-api .env/template and CA layout without private files or changing .env", () => {
    const root = sandbox();
    const original = "DATABASE_URL=keep-me\nERP_API_PROXY_SECRET=" + "b".repeat(64) + "\n";
    writeFileSync(join(root, ".env"), original);
    const result = build(root, { deployment: "compose-api" });
    const execution = run(result.script);
    expect(execution.status, execution.stderr).toBe(0);
    expect(readFileSync(join(root, ".env"), "utf8")).toBe(original);
    expect(existsSync(join(root, "private"))).toBe(false);
    expect(existsSync(join(root, "erp-api.nginx.conf.example"))).toBe(false);
    expect(existsSync(join(root, "secrets/api/ca/gateway-client-ca.crt.pem"))).toBe(true);
    expect(result.env).toContain("ERP_API_GATEWAY_CLIENT_CA_FILE=/etc/erp-api/ca/gateway-client-ca.crt.pem");
    expect(result.checks).toContain("docker compose --profile api config --quiet");
    expect(execution.stdout + execution.stderr).not.toContain("b".repeat(64));
  });

  it("preserves the existing host .env secret, including safe quotes/comments, without creating a new owner", () => {
    const secret = "Existing_Proxy_Secret_012345678901234";
    for (const value of [secret, '"' + secret + '" # retained comment', "'" + secret + "'"]) {
      const root = sandbox();
      const original = "DATABASE_URL=keep-me\nERP_API_PROXY_SECRET=" + value + "\n";
      writeFileSync(join(root, ".env"), original);
      const result = build(root);
      const execution = run(result.script);
      expect(execution.status, execution.stderr).toBe(0);
      expect(readFileSync(join(root, ".env"), "utf8")).toBe(original);
      expect(readFileSync(join(root, "private/proxy.env"), "utf8")).toBe("ERP_API_PROXY_SECRET=" + secret + "\n");
      expect(execution.stdout + execution.stderr).not.toContain(secret);
      expect(result.compose).toContain("OMIT the following entry when the existing .env already owns ERP_API_PROXY_SECRET");
    }
    const root = sandbox();
    const script = build(root).script;
    expect(run(script).status).toBe(0);
    const originalPair = readFileSync(join(root, "private/proxy.env"), "utf8");
    writeFileSync(join(root, ".env"), "ERP_API_PROXY_SECRET=" + secret + "\n");
    expect(run(script).status).not.toBe(0);
    expect(readFileSync(join(root, "private/proxy.env"), "utf8")).toBe(originalPair);
  }, 15_000);

  it("does not interleave independently generated private pairs during concurrent publication", async () => {
    const root = sandbox();
    mkdirSync(join(root, "certs"), { mode: 0o755 });
    writeFileSync(join(root, "certs/gateway-client-ca.crt.pem"), trust.ca_pem!, { mode: 0o644 });
    const bin = sandbox();
    const barrierA = join(bin, "ready-a");
    const barrierB = join(bin, "ready-b");
    writeFileSync(join(bin, "ln"), '#!/bin/sh\n/bin/ln "$@" || exit\ncase "$2" in */proxy.env) /bin/sleep .4;; esac\n', { mode: 0o755 });
    const publication = 'publish "$erp_work/proxy.env" "$erp_env_file" 600';
    const script = build(root).script;
    const ready = (own: string, other: string) => 'printf ready > "' + own + '"\nwhile [ ! -e "' + other + '" ]; do /bin/sleep .01; done\n';
    const first = script.replace(publication, ready(barrierA, barrierB) + publication);
    const second = script.replace(publication, ready(barrierB, barrierA) + "/bin/sleep .1\n" + publication);
    const env = { ...process.env, PATH: bin + ":" + process.env.PATH };
    const executions = await Promise.all([runAsync(first, env), runAsync(second, env)]);
    expect(executions.some((execution) => execution.status === 0), JSON.stringify(executions)).toBe(true);
    expect(executions.some((execution) => execution.status !== 0)).toBe(true);
    const secret = readFileSync(join(root, "private/proxy.env"), "utf8").trim().split("=")[1];
    expect(readFileSync(join(root, "private/proxy-secret.conf"), "utf8")).toBe('proxy_set_header X-ERP-Proxy-Secret "' + secret + '";\n');
    expect(executions.map((execution) => execution.stdout + execution.stderr).join("")).not.toContain(secret);
  });

  it("stops compose-api with missing or conflicting main-env secret before publishing anything", () => {
    const root = sandbox();
    const script = build(root, { deployment: "compose-api" }).script;
    expect(run(script).status).not.toBe(0);
    expect(existsSync(join(root, "secrets"))).toBe(false);
    writeFileSync(join(root, ".env"), "ERP_API_PROXY_SECRET=\n");
    const blank = run(script);
    expect(blank.status).not.toBe(0);
    expect(blank.stderr).toContain("Set ERP_API_PROXY_SECRET in the existing deployment .env");
    expect(existsSync(join(root, "secrets"))).toBe(false);
    writeFileSync(join(root, ".env"), "ERP_API_PROXY_SECRET=" + "b".repeat(64) + "\nERP_API_PROXY_SECRET=" + "c".repeat(64) + "\n");
    expect(run(script).status).not.toBe(0);
    expect(existsSync(join(root, "secrets"))).toBe(false);
  });

  it("treats a blank optional host .env secret as unset and generates a matched pair", () => {
    const root = sandbox();
    const original = "DATABASE_URL=keep-me\nERP_API_PROXY_SECRET=\n";
    writeFileSync(join(root, ".env"), original);
    const execution = run(build(root).script);
    expect(execution.status, execution.stderr).toBe(0);
    expect(readFileSync(join(root, ".env"), "utf8")).toBe(original);
    const env = readFileSync(join(root, "private/proxy.env"), "utf8");
    expect(env).toMatch(/^ERP_API_PROXY_SECRET=[a-f0-9]{64}\n$/);
    expect(readFileSync(join(root, "private/proxy-secret.conf"), "utf8")).toContain(env.trim().split("=")[1]);
  });

  it("rejects wrong CA fingerprint or active SPKI before creating installation paths", () => {
    for (const result of [
      build(sandbox(), {}, {}, { ...trust, ca_fingerprint: "0".repeat(64) }),
      build(sandbox(), {}, {}, trust, "0".repeat(64)),
      build(sandbox(), {}, {}, { ...trust, ca_pem: intermediateTrust.ca_pem, ca_fingerprint: intermediateTrust.ca_fingerprint }),
    ]) {
      const execution = run(result.script);
      expect(execution.status).not.toBe(0);
      expect(execution.stdout).not.toContain("Created:");
    }
  });

  it("preserves an incomplete or conflicting private pair and refuses changed CA/candidates", () => {
    const root = sandbox();
    mkdirSync(join(root, "private"), { mode: 0o700 });
    const env = "ERP_API_PROXY_SECRET=" + "a".repeat(64) + "\n";
    writeFileSync(join(root, "private/proxy.env"), env, { mode: 0o600 });
    const script = build(root).script;
    expect(run(script).status).not.toBe(0);
    expect(existsSync(join(root, "certs"))).toBe(false);
    expect(readFileSync(join(root, "private/proxy.env"), "utf8")).toBe(env);
    writeFileSync(join(root, "private/proxy-secret.conf"), 'proxy_set_header X-ERP-Proxy-Secret "' + "b".repeat(64) + '";\n', { mode: 0o600 });
    expect(run(script).status).not.toBe(0);
    const other = sandbox();
    const installed = build(other);
    expect(run(installed.script).status).toBe(0);
    writeFileSync(join(other, "erp-api.nginx.conf.example"), "keep existing config\n");
    expect(run(installed.script).status).not.toBe(0);
    expect(readFileSync(join(other, "erp-api.nginx.conf.example"), "utf8")).toBe("keep existing config\n");
    const caRoot = sandbox();
    mkdirSync(join(caRoot, "certs"));
    writeFileSync(join(caRoot, "certs/gateway-client-ca.crt.pem"), intermediateTrust.ca_pem!);
    expect(run(build(caRoot).script).status).not.toBe(0);
    expect(existsSync(join(caRoot, "private"))).toBe(false);
  }, 15_000); // Five real shell/OpenSSL executions also run under the full-suite CPU load.

  it("rejects symlink ancestors/destinations and unsafe private permissions", () => {
    const victim = sandbox();
    const root = sandbox();
    symlinkSync(victim, join(root, "private"));
    expect(run(build(root).script).status).not.toBe(0);
    expect(existsSync(join(victim, "proxy.env"))).toBe(false);
    const caRoot = sandbox();
    mkdirSync(join(caRoot, "certs"));
    symlinkSync(join(victim, "missing.pem"), join(caRoot, "certs/gateway-client-ca.crt.pem"));
    expect(run(build(caRoot).script).status).not.toBe(0);
    expect(existsSync(join(victim, "missing.pem"))).toBe(false);
    const modes = sandbox();
    mkdirSync(join(modes, "private"), { mode: 0o755 });
    chmodSync(join(modes, "private"), 0o755);
    expect(run(build(modes).script).status).not.toBe(0);
  });

  it("rejects public/private containment and collisions with live env/TLS paths before emitting commands", () => {
    const root = sandbox();
    for (const changes of [
      { caPath: root + "/private/gateway-ca.pem" },
      { caPath: root + "/.env" },
      { secretPath: root + "/.env" },
      { secretPath: root + "/tls/fullchain.pem", certificatePath: root + "/tls/fullchain.pem" },
      { caPath: root + "/private/proxy-secret.conf/ca.pem" },
      { secretPath: root + "/proxy-secret.conf" },
    ]) {
      expect(build(root, {}, changes).script, JSON.stringify(changes)).toBe("");
    }
  });

  it("preflights dependencies and rejects injected paths, PEM content, bad CIDRs and missing trust", () => {
    const root = sandbox();
    const emptyPath = sandbox();
    symlinkSync("/bin/sh", join(emptyPath, "sh"));
    const execution = run(build(root).script, { ...process.env, PATH: emptyPath });
    expect(execution.status).not.toBe(0);
    expect(execution.stderr).toContain("Missing dependency: openssl");
    expect(existsSync(join(root, "certs"))).toBe(false);
    expect(build(root, {}, { caPath: root + "/$(touch-pwned)" }).script).toBe("");
    expect(build(root, {}, {}, { ...trust, ca_pem: trust.ca_pem + "\nERP_GATEWAY_CA\nid\n" }).script).toBe("");
    for (const value of ["0.0.0.0/0", "::/0", "172.18.0.1;id", "999.1.1.1", "10.0.0.1/33", "10.0.0.1/32\nid"]) {
      const invalid = build(root, { trustedProxyCidrs: value });
      expect(invalid.errors.trustedProxyCidrs).toBeTruthy();
      expect(invalid.script).toBe("");
      expect(invalid.env).toBe("");
    }
    const config = buildErpApiConfig({ ...defaultErpApiConfigDraft(), rootPath: root });
    expect(buildErpApiInstall(config, { ...defaultErpApiInstallDraft(), hospitalCode: "00123", trustedProxyCidrs: "::1/128" }, null, pin).script).toBe("");
  });

  it("stops before publication when the deployment root is not writable", () => {
    const root = sandbox();
    chmodSync(root, 0o500);
    try {
      const execution = run(build(root).script);
      expect(execution.status).not.toBe(0);
      expect(execution.stderr).toContain("Deployment root must already exist and be writable.");
      expect(existsSync(join(root, "certs"))).toBe(false);
    } finally {
      chmodSync(root, 0o700);
    }
  });
});
