function validDomain(value: string): boolean {
  return value.length <= 253 && value === value.trim() && value.includes(".")
    && value.split(".").every((part) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(part))
    && /[a-z]/i.test(value.split(".").at(-1)!);
}

/** No credentials or private certificate material are embedded in this command. */
export function buildProxyPeerCommand(origin: string, domain: string, hospitalCode: string): string {
  try {
    const gateway = new URL(origin);
    if (gateway.protocol !== "https:" || gateway.origin !== origin || gateway.username || gateway.password
      || gateway.pathname !== "/" || gateway.search || gateway.hash) return "";
  } catch { return ""; }
  if (!validDomain(domain) || hospitalCode.length !== 5 || !/^[0-9]{5}$/.test(hospitalCode)) return "";

  return `python3 <<'ERP_API_PROXY_PEER'
import getpass
import http.cookiejar
import ipaddress
import json
import re
import ssl
import sys
import urllib.error
import urllib.parse
import urllib.request
import warnings

GATEWAY = ${JSON.stringify(origin)}
DOMAIN = ${JSON.stringify(domain.toLowerCase())}
HOSPITAL = ${JSON.stringify(hospitalCode)}
TIMEOUT = 20
LIMIT = 4096

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, request, file, code, message, headers, new_url):
        return None

def discover():
    cookies = http.cookiejar.CookieJar()
    opener = urllib.request.build_opener(
        urllib.request.ProxyHandler({}),
        urllib.request.HTTPSHandler(context=ssl.create_default_context()),
        urllib.request.HTTPCookieProcessor(cookies),
        NoRedirect(),
    )
    csrf = None

    def api(route, payload, token=None):
        headers = {"Content-Type": "application/json", "Accept": "application/json", "Origin": GATEWAY}
        if token is not None:
            headers["X-CSRF-Token"] = token
        request = urllib.request.Request(GATEWAY + route, data=json.dumps(payload).encode("utf-8"), headers=headers, method="POST")
        try:
            with opener.open(request, timeout=TIMEOUT) as response:
                body = response.read(LIMIT + 1)
                if response.status != 200 or len(body) > LIMIT or response.headers.get_content_type() != "application/json":
                    raise RuntimeError("Gateway returned an invalid or oversized response.")
                value = json.loads(body)
                if not isinstance(value, dict) or not isinstance(value.get("data"), dict):
                    raise RuntimeError("Gateway response is missing its data object.")
                return value["data"]
        except urllib.error.HTTPError as error:
            with error:
                body = error.read(LIMIT + 1)
                suffix = ""
                if len(body) <= LIMIT:
                    try:
                        value = json.loads(body)
                        code = value.get("error", {}).get("code") if isinstance(value, dict) else None
                        if isinstance(code, str) and re.fullmatch(r"[A-Z0-9_]{1,64}", code):
                            suffix = " (" + code + ")"
                    except (ValueError, AttributeError, TypeError):
                        pass
                raise RuntimeError("Gateway returned HTTP " + str(error.code) + suffix + "; redirects are not followed.") from None
        except (urllib.error.URLError, TimeoutError, ssl.SSLError):
            raise RuntimeError("Cannot reach Gateway using verified HTTPS. Check the URL, network and trusted server certificate.") from None
        except (ValueError, UnicodeError):
            raise RuntimeError("Gateway returned invalid JSON.") from None

    try:
        try:
            with open("/dev/tty", "r", encoding="utf-8") as terminal_input, open("/dev/tty", "w", encoding="utf-8") as terminal_output:
                terminal_output.write("Gateway admin username: ")
                terminal_output.flush()
                line = terminal_input.readline(258)
                username = line.rstrip("\\r\\n")
                if not line.endswith("\\n") or not username or len(username) > 256:
                    raise RuntimeError("Enter a valid Gateway administrator username.")
                with warnings.catch_warnings():
                    warnings.simplefilter("error", getpass.GetPassWarning)
                    password = getpass.getpass("Gateway admin password (hidden): ", stream=terminal_output)
        except (OSError, EOFError, getpass.GetPassWarning):
            raise RuntimeError("Run this command in an interactive trusted Terminal with hidden password input available.") from None
        if not password or len(password) > 4096:
            raise RuntimeError("A valid Gateway administrator password is required.")
        credentials = {"username": username, "password": password}
        try:
            login = api("/admin/api/login", credentials)
        finally:
            credentials.clear()
            password = None
        csrf = login.get("csrf_token")
        if not isinstance(csrf, str) or re.fullmatch(r"[A-Za-z0-9_-]{16,256}", csrf) is None:
            csrf = None
            raise RuntimeError("Gateway returned an invalid administrator session.")
        result = api("/admin/api/hospitals/proxy-peer", {"hospital_code": HOSPITAL, "expected_domain": DOMAIN}, csrf)
        saved_url = result.get("api_url")
        if result.get("hospital_code") != HOSPITAL or not isinstance(saved_url, str):
            raise RuntimeError("The result belongs to another hospital.")
        saved = urllib.parse.urlsplit(saved_url)
        if saved.scheme != "https" or saved.hostname != DOMAIN or saved.username is not None or saved.password is not None:
            raise RuntimeError("The result belongs to another ERP domain.")
        peer = result.get("peer_ip")
        cidr = result.get("peer_cidr")
        if not isinstance(peer, str) or not isinstance(cidr, str) or len(peer) > 64 or len(cidr) > 80 or "%" in peer:
            raise RuntimeError("Gateway returned an invalid peer address.")
        try:
            address = ipaddress.ip_address(peer)
            network = ipaddress.ip_network(cidr, strict=True)
        except ValueError:
            raise RuntimeError("Gateway returned an invalid peer CIDR.") from None
        if cidr != peer + "/" + str(address.max_prefixlen) or network.network_address != address or network.prefixlen != address.max_prefixlen:
            raise RuntimeError("Gateway did not return an exact peer host CIDR.")
        return cidr
    finally:
        if csrf is not None:
            try:
                if api("/admin/api/logout", {}, csrf).get("logged_out") is not True:
                    raise RuntimeError("Logout was not confirmed.")
            except Exception:
                print("Could not confirm Gateway logout; local session cookies were cleared.", file=sys.stderr)
        elif any(cookies):
            print("Could not confirm Gateway logout; local session cookies were cleared.", file=sys.stderr)
        cookies.clear()

try:
    print("ERP_API_TRUSTED_PROXY_CIDRS=" + discover())
except KeyboardInterrupt:
    print("Cancelled.", file=sys.stderr)
    sys.exit(130)
except RuntimeError as error:
    print(str(error), file=sys.stderr)
    sys.exit(1)
except Exception:
    print("Could not discover the ERP proxy peer. Check the Gateway login, registered hospital/domain and deployed ERP/Nginx route.", file=sys.stderr)
    sys.exit(1)
ERP_API_PROXY_PEER
`;
}
