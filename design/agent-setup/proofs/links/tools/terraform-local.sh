# terraform-local: terraform login against a local stand-in host that serves app.terraform.io's documented discovery document (app.terraform.io itself cannot be reached from this network)
setup(){
  grep -q tfe.a52poc.test /etc/hosts || echo "127.0.0.1 tfe.a52poc.test" >> /etc/hosts
  if ! ss -ltn | grep -q ':443 '; then
    mkdir -p /srv/tfe/.well-known /srv/tfe/oauth; cd /srv
    printf '{"login.v1":{"client":"terraform-cli","grant_types":["authz_code"],"authz":"/oauth/authorization","token":"/oauth/token","ports":[10000,10010]},"tfe.v2":"/api/v2/"}' > /srv/tfe/.well-known/terraform.json
    openssl req -x509 -newkey rsa:2048 -nodes -days 2 -keyout /srv/k.pem -out /srv/c.pem -subj "/CN=tfe.a52poc.test" -addext "subjectAltName=DNS:tfe.a52poc.test" 2>/dev/null
    cp /srv/c.pem /usr/local/share/ca-certificates/a52poc.crt; update-ca-certificates >/dev/null 2>&1
    (cd /srv/tfe && setsid python3 -c "
import http.server, ssl
h = http.server.SimpleHTTPRequestHandler; h.extensions_map['.json'] = 'application/json'
s = http.server.HTTPServer(('127.0.0.1', 443), h)
c = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER); c.load_cert_chain('/srv/c.pem', '/srv/k.pem'); s.socket = c.wrap_socket(s.socket, server_side=True); s.serve_forever()" >/dev/null 2>&1 &)
    sleep 1; cd $HOME
  fi
}
CMD=(terraform login tfe.a52poc.test); VERSION_CMD="terraform version"
SENDS=(--send 'Enter a value:=>yes\r')
