import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { buildProxyPeerCommand } from "./erp-api-proxy-peer-command";

const origin = "https://gateway.example.org";
const domain = "erp.example.org";
const hospital = "00123";

function run(scenario = "ready") {
  const command = buildProxyPeerCommand(origin, domain, hospital);
  const source = command.slice(command.indexOf("\n") + 1, command.lastIndexOf("ERP_API_PROXY_PEER\n"));
  const harness = `
import builtins, contextlib, email.message, getpass, http.cookiejar, io, json, ssl, sys, urllib.error, urllib.request, warnings
parameters = json.loads(sys.stdin.read())
scenario = parameters["scenario"]
calls = []
terminal_output = io.StringIO()
jar = None
password_reads = 0
fixture_password = "test-only-password-never-print"
fixture_cookie = "test-only-cookie-never-print"
fixture_csrf = "test_only_csrf_value_123456789"
original_open = builtins.open
class Terminal(io.StringIO):
    def close(self): pass
def terminal_open(path, mode="r", *args, **kwargs):
    if path != "/dev/tty": raise AssertionError("No credential or cookie files may be opened")
    if scenario == "no-tty": raise OSError("no controlling terminal")
    return Terminal("admin\\n") if mode == "r" else Terminal()
builtins.open = terminal_open
def password(prompt, stream=None):
    global password_reads
    password_reads += 1
    assert stream is not None
    if scenario == "no-hidden-input": warnings.warn("cannot hide input", getpass.GetPassWarning)
    return fixture_password
getpass.getpass = password
class Response:
    def __init__(self, data, content_type="application/json"):
        self.status = 200
        self.body = json.dumps({"data": data}).encode()
        self.headers = email.message.Message()
        self.headers["Content-Type"] = content_type
    def read(self, limit):
        assert limit == 4097
        return self.body[:limit]
    def __enter__(self): return self
    def __exit__(self, *args): pass
class Opener:
    def open(self, request, timeout):
        assert timeout == 20
        assert request.method == "POST"
        assert request.full_url.startswith("https://gateway.example.org/admin/api/")
        assert request.get_header("Origin") == "https://gateway.example.org"
        route = request.full_url.removeprefix("https://gateway.example.org")
        calls.append(route)
        data = json.loads(request.data)
        if route == "/admin/api/login":
            assert data == {"username": "admin", "password": fixture_password}
            if scenario == "redirect":
                raise urllib.error.HTTPError(request.full_url, 302, "redirect", {}, io.BytesIO(b"private redirect body"))
            jar.set_cookie(http.cookiejar.Cookie(0, "erp_gateway_admin", fixture_cookie, None, False, "gateway.example.org", False, False, "/admin/", True, True, None, True, None, None, {}))
            return Response({"csrf_token": fixture_csrf})
        assert request.get_header("X-csrf-token") == fixture_csrf
        if route == "/admin/api/logout":
            assert data == {}
            if scenario == "logout-fails":
                raise urllib.error.HTTPError(request.full_url, 503, "unavailable", {}, io.BytesIO(b"secret server body"))
            return Response({"logged_out": True})
        assert route == "/admin/api/hospitals/proxy-peer"
        assert data == {"hospital_code": "00123", "expected_domain": "erp.example.org"}
        if scenario == "upstream-error":
            body = json.dumps({"error": {"code": "PROXY_PEER_UNAVAILABLE", "message": fixture_password}}).encode()
            raise urllib.error.HTTPError(request.full_url, 503, "unavailable", {}, io.BytesIO(body))
        result = {"hospital_code": "00123", "api_url": "https://erp.example.org:11448", "peer_ip": "172.18.0.1", "peer_cidr": "172.18.0.1/32"}
        if scenario == "ipv6": result.update(peer_ip="2001:db8::12", peer_cidr="2001:db8::12/128")
        if scenario == "mapped-ipv6": result.update(peer_ip="::ffff:172.18.0.1", peer_cidr="::ffff:172.18.0.1/128")
        if scenario == "wrong-code": result["hospital_code"] = "54321"
        if scenario == "wrong-domain": result["api_url"] = "https://another.example.org"
        if scenario == "wrong-prefix": result["peer_cidr"] = "172.18.0.1/24"
        if scenario == "other-peer": result["peer_cidr"] = "172.18.0.2/32"
        if scenario == "scope-id": result.update(peer_ip="fe80::1%eth0", peer_cidr="fe80::1%eth0/128")
        response = Response(result)
        if scenario == "oversized": response.body = b"x" * 4097
        if scenario == "not-json": response.headers.replace_header("Content-Type", "text/html")
        return response
def build_opener(*handlers):
    global jar
    https = next(handler for handler in handlers if isinstance(handler, urllib.request.HTTPSHandler))
    assert https._context.check_hostname is True
    assert https._context.verify_mode == ssl.CERT_REQUIRED
    redirect = next(handler for handler in handlers if isinstance(handler, urllib.request.HTTPRedirectHandler))
    assert redirect.redirect_request(None, None, 302, "redirect", {}, "https://attacker.example/") is None
    jar = next(handler.cookiejar for handler in handlers if isinstance(handler, urllib.request.HTTPCookieProcessor))
    assert type(jar) is http.cookiejar.CookieJar
    return Opener()
urllib.request.build_opener = build_opener
output, errors = io.StringIO(), io.StringIO()
status = 0
with contextlib.redirect_stdout(output), contextlib.redirect_stderr(errors):
    try: exec(compile(parameters["source"], "generated-command", "exec"), {"__name__": "__main__"})
    except SystemExit as error: status = error.code
builtins.open = original_open
assert jar is None or len(jar) == 0
print(json.dumps({"status": status, "stdout": output.getvalue(), "stderr": errors.getvalue(), "calls": calls, "passwordReads": password_reads}))
`;
  return JSON.parse(execFileSync("rtk", ["proxy", "python3", "-c", harness], {
    input: JSON.stringify({ source, scenario }), encoding: "utf8",
  })) as { status: number; stdout: string; stderr: string; calls: string[]; passwordReads: number };
}

describe("terminal proxy-peer discovery command", () => {
  it("requires an exact HTTPS origin and validated public target fields", () => {
    expect(buildProxyPeerCommand(origin, domain, hospital)).toContain("python3 <<'ERP_API_PROXY_PEER'");
    for (const invalid of ["http://gateway.example.org", origin + "/", origin + "/admin", origin + "?x=1", origin + "#fragment", "https://user:pass@gateway.example.org", "https://GATEWAY.example.org", "https://gateway.example.org\n"]) {
      expect(buildProxyPeerCommand(invalid, domain, hospital)).toBe("");
    }
    for (const invalid of ["erp", "erp.example.org\n", "erp.example.org:443", "https://erp.example.org", "erp.example.org/", "$(touch /tmp/no)", "a..example.org"]) {
      expect(buildProxyPeerCommand(origin, invalid, hospital)).toBe("");
    }
    for (const invalid of ["1234", "123456", "00123\n", "abcde"]) expect(buildProxyPeerCommand(origin, domain, invalid)).toBe("");
  });

  it.each([
    ["ready", "172.18.0.1/32"], ["ipv6", "2001:db8::12/128"], ["mapped-ipv6", "::ffff:172.18.0.1/128"],
  ])("prints the .env line with the verified exact host CIDR for %s and closes its admin session", (scenario, cidr) => {
    const result = run(scenario);
    expect(result.status).toBe(0);
    expect(result.stdout).toBe("ERP_API_TRUSTED_PROXY_CIDRS=" + cidr + "\n");
    expect(result.stderr).toBe("");
    expect(result.calls).toEqual(["/admin/api/login", "/admin/api/hospitals/proxy-peer", "/admin/api/logout"]);
  });

  it.each(["wrong-code", "wrong-domain", "wrong-prefix", "other-peer", "scope-id", "oversized", "not-json", "upstream-error"])("rejects %s without printing credentials and still attempts logout", (scenario) => {
    const result = run(scenario);
    expect(result.status).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.calls.at(-1)).toBe("/admin/api/logout");
    expect(result.stderr).not.toMatch(/test-only-password|test-only-cookie|test_only_csrf|secret server body|Traceback/);
    expect(result.stderr.length).toBeLessThan(400);
  });

  it.each(["no-tty", "no-hidden-input"])("fails before HTTP when %s instead of falling back to echoed input", (scenario) => {
    const result = run(scenario);
    expect(result.status).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.calls).toEqual([]);
    expect(result.stderr).toContain("interactive trusted Terminal");
  });

  it("refuses redirects and never sends an authenticated request to another destination", () => {
    const result = run("redirect");
    expect(result.status).toBe(1);
    expect(result.calls).toEqual(["/admin/api/login"]);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("redirects are not followed");
  });

  it("retains a verified result if logout cannot be confirmed and clears RAM cookies", () => {
    const result = run("logout-fails");
    expect(result.status).toBe(0);
    expect(result.stdout).toBe("ERP_API_TRUSTED_PROXY_CIDRS=172.18.0.1/32\n");
    expect(result.stderr).toContain("Could not confirm Gateway logout");
    expect(result.stderr).not.toContain("secret server body");
  });
});
