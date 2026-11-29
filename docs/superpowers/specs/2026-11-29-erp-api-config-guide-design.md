# ERP API configuration guide

User request: put a concise, understandable guide in Gateway, with editable domain and port fields and buttons that copy the resulting configuration.

The guide extends Settings in the existing indigo/gold design system. Its heading is **คู่มือตั้งค่า ERP API**. The two primary fields are the public ERP domain and the internal ERP port; HTTPS stays on 443. Examples start with `demo.hospital-erp.org` and `11447`. A collapsed advanced section edits the backend host and file paths visible to Nginx. Defaults follow the domain, while explicitly edited paths survive later domain changes.

Generate a complete HTTPS Nginx server block using the existing ERP module security contract. Keep the Gateway certificate assertions and proxy-secret include together at server level, protect `/api` and `/api/`, and preserve the URI in every `proxy_pass`. Use an inline backend address so several hospital vhosts do not introduce duplicate upstream names. The generator validates every interpolated value and disables generated output when invalid. Copy uses the current validated value and supports manual selection when the Clipboard API is unavailable on HTTP LAN.

The short operational steps cover ERP environment configuration, the public Gateway CA, a separate matching proxy secret for each ERP deployment, Nginx validation, and the exact Gateway base URL without `/api`. The browser generates text only; operators apply it using their existing deployment workflow. No secret values are fetched, generated, stored or displayed by the guide, and no new runtime flags or dependencies are introduced.

Alternatives considered: a Markdown-only guide lacks the requested editable/copyable configuration; a separate page adds navigation for this small task; extending Settings keeps connection information together. Existing certificate signing instructions remain focused on the client certificate lifecycle.

Verification: generator and rendered-control tests cover invalid/injected input, public versus backend ports, path overrides, inherited identity headers, preserved URIs, current-value copying and HTTP clipboard fallback. Build the Angular UI, check generated Nginx syntax with temporary synthetic TLS files, and inspect wide/narrow layouts in both themes.
