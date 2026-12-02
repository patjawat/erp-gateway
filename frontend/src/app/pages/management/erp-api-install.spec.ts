import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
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
const fixtureProxySecret = "a".repeat(64);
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

function sandbox(withSecret = true): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "erp-install-script-")));
  sandboxes.push(root);
  if (withSecret) writeFileSync(join(root, ".env"), "DATABASE_URL=keep-me\nERP_API_PROXY_SECRET=" + fixtureProxySecret + "\n", { mode: 0o600 });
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
  it("prepares local files before the terminal proxy-peer check without clearing existing trusted CIDRs", () => {
    const root = sandbox();
    const original = "DATABASE_URL=keep-me\nERP_API_PROXY_SECRET=" + fixtureProxySecret + "\nERP_API_TRUSTED_PROXY_CIDRS=172.18.0.7/32\n";
    writeFileSync(join(root, ".env"), original);
    for (const trustedProxyCidrs of ["", " \t\n"]) {
      const result = build(root, { trustedProxyCidrs });
      expect(result.errors).toEqual({});
      expect(result.script).not.toBe("");
      expect(result.env).not.toMatch(/^ERP_API_TRUSTED_PROXY_CIDRS=/m);
      expect(result.env).toContain("# Check the proxy peer in the Gateway setup guide after loading Nginx and ERP configuration.");
      expect(result.env).toContain("Preserve any existing ERP_API_TRUSTED_PROXY_CIDRS");
      expect(result.checks).toContain("# After loading Nginx and ERP, check the proxy peer in the Gateway setup guide.");
    }
    const execution = run(build(root, { trustedProxyCidrs: "" }).script);
    expect(execution.status, execution.stderr).toBe(0);
    expect(existsSync(join(root, "private/proxy.env"))).toBe(false);
    expect(existsSync(join(root, "private/proxy-secret.conf"))).toBe(true);
    expect(existsSync(join(root, "certs/gateway-client-ca.crt.pem"))).toBe(true);
    expect(readFileSync(join(root, ".env"), "utf8")).toBe(original);
  });

  it("includes manually supplied valid proxy CIDRs in the ERP environment fragment", () => {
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
      expect(result.env).not.toContain("# Check the proxy peer in the Gateway setup guide after loading Nginx and ERP configuration.");
    }
  });

  it("derives the Nginx include from the existing .env and retains it, the CA and candidate on reruns", () => {
    const root = sandbox();
    const original = readFileSync(join(root, ".env"), "utf8");
    const envModified = statSync(join(root, ".env")).mtimeMs;
    const result = build(root);
    expect(result.errors).toEqual({});
    expect(result.compose).toContain(join(root, "certs/gateway-client-ca.crt.pem") + ":/etc/erp-api/gateway-client-ca.crt.pem:ro");
    expect(result.env).not.toContain("ERP_API_GATEWAY_CLIENT_CA_FILE");
    const first = run(result.script);
    expect(first.status, first.stderr).toBe(0);
    const privateRoot = join(root, "private");
    const conf = 'proxy_set_header X-ERP-Proxy-Secret "' + fixtureProxySecret + '";\n';
    expect(readFileSync(join(privateRoot, "proxy-secret.conf"), "utf8")).toBe(conf);
    expect(existsSync(join(privateRoot, "proxy.env"))).toBe(false);
    expect(result.script).not.toContain("proxy.env");
    expect(result.compose).not.toContain("proxy.env");
    expect(first.stdout + first.stderr).not.toContain(fixtureProxySecret);
    expect(statSync(privateRoot).mode & 0o777).toBe(0o700);
    expect(statSync(join(privateRoot, "proxy-secret.conf")).mode & 0o777).toBe(0o600);
    expect(statSync(join(root, "certs")).mode & 0o777).toBe(0o755);
    expect(statSync(join(root, "certs/gateway-client-ca.crt.pem")).mode & 0o777).toBe(0o644);
    const candidate = readFileSync(join(root, "erp-api.nginx.conf.example"), "utf8");
    expect(candidate).toContain("proxy_set_header Host $host;");
    expect(candidate).toContain("$ssl_client_verify != SUCCESS");
    const modified = statSync(join(privateRoot, "proxy-secret.conf")).mtimeMs;
    const retry = run(result.script);
    expect(retry.status, retry.stderr).toBe(0);
    expect(readFileSync(join(privateRoot, "proxy-secret.conf"), "utf8")).toBe(conf);
    expect(statSync(join(privateRoot, "proxy-secret.conf")).mtimeMs).toBe(modified);
    expect(readFileSync(join(root, ".env"), "utf8")).toBe(original);
    expect(statSync(join(root, ".env")).mtimeMs).toBe(envModified);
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

  it("uses the ERP .env without prompting or private files, and prompts privately on a separate Nginx host", () => {
    const secret = "Shared_Administrator_Secret_0123456789";
    const erpRoot = sandbox();
    const original = "DATABASE_URL=keep-me\nERP_API_PROXY_SECRET=" + secret + "\n";
    writeFileSync(join(erpRoot, ".env"), original);
    const nginxRoot = sandbox(false);
    const erp = build(erpRoot, { role: "erp" });
    const nginx = build(nginxRoot, { role: "nginx" }, {
      backendHost: "10.20.30.40", backendScheme: "https",
      backendTLSName: "erp.internal.example.org", backendCAPath: "/srv/tls/erp-server-ca.pem",
    });
    const erpRun = run(erp.script);
    const nginxRun = runWithSecret(nginx.script, secret);
    expect(erpRun.status, erpRun.stderr).toBe(0);
    expect(nginxRun.status, nginxRun.output).toBe(0);
    expect(nginxRun.sent).toBe(true);
    expect(erpRun.stdout + erpRun.stderr + nginxRun.output).not.toContain(secret);
    expect(readFileSync(join(erpRoot, ".env"), "utf8")).toBe(original);
    expect(existsSync(join(erpRoot, "certs/gateway-client-ca.crt.pem"))).toBe(true);
    expect(existsSync(join(erpRoot, "private"))).toBe(false);
    expect(readFileSync(join(nginxRoot, "private/proxy-secret.conf"), "utf8")).toContain(secret);
    expect(existsSync(join(erpRoot, "private/proxy-secret.conf"))).toBe(false);
    expect(existsSync(join(erpRoot, "erp-api.nginx.conf.example"))).toBe(false);
    expect(existsSync(join(nginxRoot, "private/proxy.env"))).toBe(false);
    expect(existsSync(join(nginxRoot, ".env"))).toBe(false);
    expect(existsSync(join(nginxRoot, "certs/gateway-client-ca.crt.pem"))).toBe(true);
    expect(existsSync(join(nginxRoot, "erp-api.nginx.conf.example"))).toBe(true);
    expect(nginx.env).toBe("");
    expect(nginx.compose).toBe("");
    expect(run(erp.script).status).toBe(0);
    const retry = runWithSecret(nginx.script, secret);
    expect(retry.status, retry.output).toBe(0);
    expect(retry.output).not.toContain(secret);
  }, 15_000);

  it("rejects direct HTTP to separate hosts while allowing a loopback protected-tunnel endpoint", () => {
    expect(build(sandbox(), { role: "nginx" }, { backendHost: "10.20.30.40" }).errors.transport).toBeTruthy();
    expect(build(sandbox(), { role: "nginx" }, { backendHost: "127.0.0.1" }).errors).toEqual({});
  });

  it("uses a local Nginx .env secret without prompting or modifying the file", () => {
    const root = sandbox();
    const original = readFileSync(join(root, ".env"), "utf8");
    const result = build(root, { role: "nginx" });
    const execution = run(result.script);
    expect(execution.status, execution.stderr).toBe(0);
    expect(readFileSync(join(root, ".env"), "utf8")).toBe(original);
    expect(readFileSync(join(root, "private/proxy-secret.conf"), "utf8")).toBe('proxy_set_header X-ERP-Proxy-Secret "' + fixtureProxySecret + '";\n');
    expect(existsSync(join(root, "private/proxy.env"))).toBe(false);
    expect(existsSync(join(root, "certs/gateway-client-ca.crt.pem"))).toBe(true);
    expect(existsSync(join(root, "erp-api.nginx.conf.example"))).toBe(true);
    expect(result.env).toBe("");
    expect(result.compose).toBe("");
    expect(execution.stdout + execution.stderr).not.toContain(fixtureProxySecret);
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
    expect(result.env).not.toContain("ERP_API_GATEWAY_CLIENT_CA_FILE");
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
      expect(existsSync(join(root, "private/proxy.env"))).toBe(false);
      expect(readFileSync(join(root, "private/proxy-secret.conf"), "utf8")).toBe('proxy_set_header X-ERP-Proxy-Secret "' + secret + '";\n');
      expect(execution.stdout + execution.stderr).not.toContain(secret);
      expect(result.compose).not.toContain("proxy.env");
    }
  }, 15_000);

  it("ignores an existing proxy.env and uses only the deployment .env without modifying either file", () => {
    const root = sandbox();
    const original = readFileSync(join(root, ".env"), "utf8");
    mkdirSync(join(root, "private"), { mode: 0o700 });
    const legacyPath = join(root, "private/proxy.env");
    const legacy = "not a valid secret file; do not read or rewrite\n";
    writeFileSync(legacyPath, legacy, { mode: 0o666 });
    chmodSync(legacyPath, 0o666);
    const modified = statSync(legacyPath).mtimeMs;
    const result = build(root);
    expect(result.script).not.toContain("proxy.env");
    expect(result.compose).not.toContain("proxy.env");
    const execution = run(result.script);
    expect(execution.status, execution.stderr).toBe(0);
    expect(readFileSync(join(root, "private/proxy-secret.conf"), "utf8")).toBe('proxy_set_header X-ERP-Proxy-Secret "' + fixtureProxySecret + '";\n');
    expect(readFileSync(join(root, ".env"), "utf8")).toBe(original);
    expect(readFileSync(legacyPath, "utf8")).toBe(legacy);
    expect(statSync(legacyPath).mtimeMs).toBe(modified);
    expect(statSync(legacyPath).mode & 0o777).toBe(0o666);
    expect(execution.stdout + execution.stderr).not.toContain(fixtureProxySecret);
  });

  it("publishes one .env-derived include without duplicate or mismatched files during concurrent runs", async () => {
    const root = sandbox();
    const original = readFileSync(join(root, ".env"), "utf8");
    mkdirSync(join(root, "certs"), { mode: 0o755 });
    writeFileSync(join(root, "certs/gateway-client-ca.crt.pem"), trust.ca_pem!, { mode: 0o644 });
    const bin = sandbox();
    writeFileSync(join(bin, "ln"), [
      "#!/bin/sh",
      'case "$2" in */proxy-secret.conf)',
      "  (",
      '    : > "' + bin + '/ready.$$"',
      "    erp_wait=0",
      "    while :; do",
      '      set -- "' + bin + '"/ready.*',
      '      [ "$#" -ge 2 ] && break',
      "      erp_wait=$((erp_wait + 1))",
      '      [ "$erp_wait" -lt 500 ] || exit 99',
      "      /bin/sleep .01",
      "    done",
      "  ) || exit",
      "esac",
      'exec /bin/ln "$@"',
      "",
    ].join("\n"), { mode: 0o755 });
    const script = build(root).script;
    const env = { ...process.env, PATH: bin + ":" + process.env.PATH };
    const executions = await Promise.all([runAsync(script, env), runAsync(script, env)]);
    expect(executions.some((execution) => execution.status === 0), JSON.stringify(executions)).toBe(true);
    expect(readdirSync(bin).filter((name) => name.startsWith("ready."))).toHaveLength(2);
    expect(readFileSync(join(root, "private/proxy-secret.conf"), "utf8")).toBe('proxy_set_header X-ERP-Proxy-Secret "' + fixtureProxySecret + '";\n');
    expect(readdirSync(join(root, "private"))).toEqual(["proxy-secret.conf"]);
    expect(readFileSync(join(root, ".env"), "utf8")).toBe(original);
    expect(executions.map((execution) => execution.stdout + execution.stderr).join("")).not.toContain(fixtureProxySecret);
  }, 15_000);

  for (const changes of [{ role: "combined" }, { role: "erp" }, { deployment: "compose-api" }] satisfies Partial<ErpApiInstallDraft>[]) {
    it("requires a valid existing deployment .env secret before publication for " + (changes.deployment || changes.role), () => {
      for (const original of [
        null,
        "DATABASE_URL=keep-me\n",
        "DATABASE_URL=keep-me\nERP_API_PROXY_SECRET=\n",
        'ERP_API_PROXY_SECRET="" # empty\n',
        "ERP_API_PROXY_SECRET=too-short\n",
        "ERP_API_PROXY_SECRET=" + "b".repeat(64) + "\nERP_API_PROXY_SECRET=" + "c".repeat(64) + "\n",
      ]) {
        const root = sandbox(false);
        if (original !== null) writeFileSync(join(root, ".env"), original);
        const execution = run(build(root, changes).script);
        expect(execution.status, JSON.stringify({ changes, original, stderr: execution.stderr })).not.toBe(0);
        expect(existsSync(join(root, "private"))).toBe(false);
        expect(existsSync(join(root, "certs"))).toBe(false);
        expect(existsSync(join(root, "secrets"))).toBe(false);
        expect(existsSync(join(root, "erp-api.nginx.conf.example"))).toBe(false);
        if (original !== null) expect(readFileSync(join(root, ".env"), "utf8")).toBe(original);
        else expect(existsSync(join(root, ".env"))).toBe(false);
      }
    }, 15_000);
  }

  it("does not fall back to a valid proxy.env when the deployment .env secret is absent", () => {
    const root = sandbox(false);
    mkdirSync(join(root, "private"), { mode: 0o700 });
    const legacy = "ERP_API_PROXY_SECRET=" + fixtureProxySecret + "\n";
    writeFileSync(join(root, "private/proxy.env"), legacy, { mode: 0o600 });
    const execution = run(build(root).script);
    expect(execution.status).not.toBe(0);
    expect(existsSync(join(root, "certs"))).toBe(false);
    expect(existsSync(join(root, "private/proxy-secret.conf"))).toBe(false);
    expect(readFileSync(join(root, "private/proxy.env"), "utf8")).toBe(legacy);
    expect(execution.stdout + execution.stderr).not.toContain(fixtureProxySecret);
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

  it("preserves conflicting or malformed existing includes and refuses publication", () => {
    for (const conf of [
      'proxy_set_header X-ERP-Proxy-Secret "' + "b".repeat(64) + '";\n',
      'proxy_set_header X-ERP-Proxy-Secret "' + fixtureProxySecret + '";\ninclude other.conf;\n',
      'proxy_set_header X-ERP-Proxy-Secret "too-short";\n',
      "keep existing configuration\n",
    ]) {
      const root = sandbox();
      const original = readFileSync(join(root, ".env"), "utf8");
      mkdirSync(join(root, "private"), { mode: 0o700 });
      writeFileSync(join(root, "private/proxy-secret.conf"), conf, { mode: 0o600 });
      const execution = run(build(root).script);
      expect(execution.status).not.toBe(0);
      expect(existsSync(join(root, "certs"))).toBe(false);
      expect(existsSync(join(root, "erp-api.nginx.conf.example"))).toBe(false);
      expect(existsSync(join(root, "private/proxy.env"))).toBe(false);
      expect(readFileSync(join(root, "private/proxy-secret.conf"), "utf8")).toBe(conf);
      expect(readFileSync(join(root, ".env"), "utf8")).toBe(original);
      expect(execution.stdout + execution.stderr).not.toContain(fixtureProxySecret);
      expect(execution.stdout + execution.stderr).not.toContain("b".repeat(64));
    }
  }, 15_000);

  it("refuses changed CA bundles and Nginx candidates without overwriting them", () => {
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
  }, 15_000);

  it("rejects symlink ancestors/destinations and unsafe private permissions", () => {
    const victim = sandbox();
    const root = sandbox();
    symlinkSync(victim, join(root, "private"));
    expect(run(build(root).script).status).not.toBe(0);
    expect(existsSync(join(victim, "proxy-secret.conf"))).toBe(false);
    const confRoot = sandbox();
    mkdirSync(join(confRoot, "private"), { mode: 0o700 });
    const victimConf = join(victim, "existing.conf");
    const originalConf = 'proxy_set_header X-ERP-Proxy-Secret "' + fixtureProxySecret + '";\n';
    writeFileSync(victimConf, originalConf, { mode: 0o600 });
    symlinkSync(victimConf, join(confRoot, "private/proxy-secret.conf"));
    expect(run(build(confRoot).script).status).not.toBe(0);
    expect(readFileSync(victimConf, "utf8")).toBe(originalConf);
    expect(existsSync(join(confRoot, "certs"))).toBe(false);
    const caRoot = sandbox();
    mkdirSync(join(caRoot, "certs"));
    symlinkSync(join(victim, "missing.pem"), join(caRoot, "certs/gateway-client-ca.crt.pem"));
    expect(run(build(caRoot).script).status).not.toBe(0);
    expect(existsSync(join(victim, "missing.pem"))).toBe(false);
    const modes = sandbox();
    mkdirSync(join(modes, "private"), { mode: 0o755 });
    chmodSync(join(modes, "private"), 0o755);
    expect(run(build(modes).script).status).not.toBe(0);
    const confModes = sandbox();
    mkdirSync(join(confModes, "private"), { mode: 0o700 });
    const confPath = join(confModes, "private/proxy-secret.conf");
    writeFileSync(confPath, originalConf, { mode: 0o644 });
    chmodSync(confPath, 0o644);
    expect(run(build(confModes).script).status).not.toBe(0);
    expect(readFileSync(confPath, "utf8")).toBe(originalConf);
    expect(statSync(confPath).mode & 0o777).toBe(0o644);
    expect(existsSync(join(confModes, "certs"))).toBe(false);
  }, 15_000);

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
