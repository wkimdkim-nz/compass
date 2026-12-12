#!/usr/bin/env bash
#
# Answers "is the deployed app working?" in one command, from the laptop, after an apply.
#
# This is the *only* automated seam against the deployed environment, and there is no second one.
# It is an HTTP client rather than a browser on purpose: nothing newly at risk in a deployed
# environment is client-side. What is new is header-level, DNS-level and networking-level — cookie
# attributes, the origin lock, cache behaviour, whether the secrets resolved — and curl asserts on
# those far more precisely than a rendered page can. Client behaviour is already owned by the
# SPA's own seam and is not re-tested here.
#
# Every assertion is **named for the silent failure it catches**, and they run **cheapest first**,
# so a red line says what broke rather than only that something did. The failures being hunted are
# the ones that present as "the app is broken" with no obvious cause — above all CloudFront
# stripping cookies, where the SPA renders perfectly and every authenticated call 401s.
#
# It leaves its two users behind. Teardown is the cleanup (`terraform -chdir=infra/app destroy`), and
# each run mints a fresh unique email so repeated runs never collide on the unique-username
# constraint. The projection it saves is gone by the end only because the delete is under test.
#
# Needs: bash, curl (built with telnet://, as every mainstream build is — assertion 2 says why), jq,
# and `aws` with a session that can update and describe the ECS service — the last assertion
# forces a deployment, which no HTTP client can do. `terraform` as well when it
# is run bare, because that is where it reads the base URL and the cluster and service from; given
# all three as arguments it never looks.
#
# Usage: scripts/smoke-deployed.sh [base-url] [cluster] [service]
#
# All three are arguments so this can run from CI later without being rewritten. Omitted, they are
# read from the applied stacks, which is what makes the hand-run a bare command.
set -Eeuo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$repo_root"

REGION="${REGION:-ap-southeast-2}"

# Two budgets, because the two kinds of request fail differently. Ordinary requests get a generous
# ceiling so a cold edge or a just-started task is not read as an outage. The direct-origin probe
# gets a short one, because there a timeout is the *expected* answer and waiting for it is the
# whole cost of the assertion.
CONNECT_TIMEOUT="${CONNECT_TIMEOUT:-10}"
MAX_TIME="${MAX_TIME:-30}"
ORIGIN_TIMEOUT="${ORIGIN_TIMEOUT:-15}"

# The company the lookup, save and load assertions use, and the CIK the SEC files it under: the
# one thing in a lookup's answer that tells the real fundamentals source from the stub.
TICKER="AAPL"
TICKER_CIK="320193"

for cmd in curl jq; do
  command -v "$cmd" >/dev/null || { echo "missing required command: $cmd" >&2; exit 2; }
done

# The direct-origin probe is a raw TCP connection, which curl only offers as `telnet://` (assertion
# 2 says why it has to be raw). Every mainstream build has it, but one without it would turn the
# probe into a protocol error eight lines from the top of a run, so it is a precondition here.
curl_version="$(curl --version)"
grep -qE '^Protocols:.*[[:space:]]telnet([[:space:]]|$)' <<<"$curl_version" \
  || { echo "curl was built without telnet:// support, which the direct-origin probe needs for a raw TCP connection" >&2; exit 2; }

base_url="${1:-}"
cluster="${2:-}"
service="${3:-}"

if [[ -z "$base_url" ]]; then
  command -v terraform >/dev/null || { echo "missing required command: terraform (or pass a base URL)" >&2; exit 2; }
  domain="$(terraform -chdir=infra/foundation output -raw domain_name 2>/dev/null || true)"
  [[ -n "$domain" ]] || {
    echo "No base URL given and the foundation stack has no outputs to read one from." >&2
    echo "Pass one: scripts/smoke-deployed.sh https://financial-compass.dev <cluster> <service>" >&2
    exit 2
  }
  base_url="https://${domain}"
fi

if [[ -z "$cluster" || -z "$service" ]]; then
  command -v terraform >/dev/null || { echo "missing required command: terraform (or pass cluster and service)" >&2; exit 2; }
  if ! app_outputs="$(terraform -chdir=infra/app output -json 2>/dev/null)" \
    || [[ "$(jq -r 'length' <<<"$app_outputs")" == "0" ]]; then
    echo "The app stack has no outputs, so it is not applied. Bring it up first — see infra/README.md." >&2
    exit 2
  fi
  cluster="${cluster:-$(jq -r '.cluster_name.value // empty' <<<"$app_outputs")}"
  service="${service:-$(jq -r '.service_name.value // empty' <<<"$app_outputs")}"
  [[ -n "$cluster" && -n "$service" ]] || {
    echo "The app stack has outputs but not cluster_name and service_name, so it is a stack this" >&2
    echo "script does not know how to drive. Re-apply it, or pass them as arguments." >&2
    exit 2
  }
fi

base_url="${base_url%/}"

# ⚠️ The scheme is settled here rather than assumed, because every later line depends on it and two
# of them fail *silently* without it. `${base_url#*://}` is a no-op on a bare hostname, so `apex`
# would keep a scheme it never had; and curl defaults a scheme-less URL to plaintext, so assertion
# 1 would pass green over http while its name says HTTPS. The deployed site is https by
# construction — CloudFront's viewer protocol policy is redirect-to-https — so a missing scheme is
# filled in and a plaintext one is a mistake about what is being smoked, not a mode to support.
case "$base_url" in
  https://*) ;;
  http://*) echo "The base URL is plaintext: ${base_url}. The deployed site is HTTPS only — CloudFront redirects http to https, so a plaintext run would assert against a redirect rather than the app." >&2; exit 2 ;;
  *://*) echo "Unsupported scheme in base URL: ${base_url}" >&2; exit 2 ;;
  *) base_url="https://${base_url}" ;;
esac

apex="${base_url#*://}"
apex="${apex%%/*}"

# The name CloudFront sends /api/* to, which assertion 2 proves is unreachable from here.
#
# Derived from the base URL rather than read out of the foundation stack's `origin_hostname`
# output, deliberately and for the reason `verify-foundation.sh` gives for deriving the same name:
# the point is to check the world rather than the plan, and a probe aimed by the state file cannot
# fail when the state and the world disagree. The override is the escape hatch for a base URL that
# is not the apex this origin belongs to.
ORIGIN_HOSTNAME="${ORIGIN_HOSTNAME:-api-origin.${apex}}"

# The AWS session is a *precondition*, not an assertion, so it is checked here rather than being
# discovered at assertion 16 after fifteen passes have already been printed. Same exit code as a
# missing command, for the same reason: it is a fact about this laptop, not about the deployment.
command -v aws >/dev/null || { echo "missing required command: aws" >&2; exit 2; }
aws() { command aws --region "$REGION" "$@"; }
if ! aws sts get-caller-identity >/dev/null 2>&1; then
  echo "The AWS session is not usable, most often because it has expired. Sign in again and re-run." >&2
  echo "The last assertion forces a deployment and cannot be done over HTTP alone." >&2
  exit 2
fi

workdir="$(mktemp -d)"
trap 'rm -rf "$workdir"' EXIT

body_path="${workdir}/body"
headers_path="${workdir}/headers"
jar_a="${workdir}/jar-a"
jar_b="${workdir}/jar-b"

assertion=0
step() { assertion=$((assertion + 1)); printf '\n%d. %s\n' "$assertion" "$1"; }
pass() { printf '  \033[32mPASS\033[0m  %s\n' "$1"; }

# ⚠️ Exits. Unlike `verify-foundation.sh`, which reports on every property of a stack that is
# simply *there*, this walks one session forwards: a failed register leaves nothing to check a
# cookie on, and a failed deployment leaves nothing to re-check a session against. Everything after
# a failure here would be noise, so the first failure is the end of the run.
fail() {
  printf '  \033[31mFAIL\033[0m  %s\n         %s\n' "$1" "${2:-}" >&2
  exit 1
}

# One request. Leaves the status code in `status`, the body in `$body_path` and the *raw* response
# headers in `$headers_path` — raw because assertion 4 has to read cookie attributes that no cookie
# jar preserves. Returns curl's own exit code so a caller can tell a refusal from an answer.
http() {
  local method="$1" url="$2"
  shift 2
  curl_rc=0
  : >"$body_path"
  : >"$headers_path"
  status="$(curl -sS -X "$method" "$url" \
    -o "$body_path" -D "$headers_path" -w '%{http_code}' \
    --connect-timeout "$CONNECT_TIMEOUT" --max-time "$MAX_TIME" \
    "$@" 2>"${workdir}/curl-err")" || curl_rc=$?
  (( curl_rc == 0 )) || return "$curl_rc"
  refuse_cache_hit "$url"
}

# Why a request never reached an answer. ⚠️ It reads `curl_rc` rather than `$?`, because every
# caller is an `if ! http ...` and inside that block `$?` is the negation's status, not curl's.
curl_failed() {
  printf 'curl exited %s — %s' "$curl_rc" "$(tr -d '\n' <"${workdir}/curl-err" | cut -c1-200)"
}

# Every value of one header from the raw response, lowercased name, CR stripped.
header() {
  tr -d '\r' <"$headers_path" | awk -v want="$1" 'tolower($0) ~ "^" want ":" {
    sub(/^[^:]*:[ \t]*/, ""); print
  }'
}

# Applied to *every* /api/* response, not only assertion 6's, because a cached authenticated
# response is one user's data served to another and it does not matter which path leaks it. This is
# the only cheap witness for that: CloudFront reports the decision in `X-Cache` on every response,
# and the /api/* behaviour is configured with CachingDisabled precisely so it always reads Miss.
refuse_cache_hit() {
  case "$1" in */api/*) ;; *) return 0 ;; esac
  local x_cache
  x_cache="$(header x-cache)"
  if [[ "$x_cache" == *Hit* ]]; then
    fail "no /api/* response is served from CloudFront's cache" \
      "$1 answered with X-Cache: ${x_cache} — the /api/* behaviour's cache policy is not CachingDisabled, and authenticated responses are being served to the wrong users"
  fi
}

# The body as a jq expression, or empty when the body is not JSON at all.
json() { jq -r "$1" <"$body_path" 2>/dev/null || true; }

# --- The account this run uses ------------------------------------------------------------------
#
# Fresh every run, and never deleted: the unique-username constraint is the only thing a repeat run
# could collide on, and a unique email is cheaper than a cleanup path that has to authenticate to
# do its work. `.invalid` is reserved (RFC 2606), so nothing here can ever reach a real inbox.

run_id="$(date -u +%Y%m%d%H%M%S)-$$-${RANDOM}"
email_a="smoke-${run_id}-a@example.invalid"
email_b="smoke-${run_id}-b@example.invalid"
password="smoke-${run_id}-$(od -An -N8 -tx1 /dev/urandom | tr -d ' \n')"

credentials() { jq -nc --arg email "$1" --arg password "$password" '{email: $email, password: $password}'; }

echo "Smoking ${base_url} (service ${service} on ${cluster}, region ${REGION})"
echo "Run ${run_id}"

# 1 — The whole delivery path in one request. Everything below is unreadable if this is red, and
#     it costs one GET, so it goes first.
step "The SPA loads over HTTPS (catches: CloudFront, the bucket or the certificate is dead)"
if ! http GET "$base_url/"; then
  fail "GET ${base_url}/ answers" "$(curl_failed)"
fi
[[ "$status" == "200" ]] || fail "GET ${base_url}/ returns 200" "returned ${status}"
grep -q 'id="root"' "$body_path" \
  || fail "the response is the SPA's index.html" "200, but the body has no #root — the bucket is serving something else"
# The built index.html names fingerprinted bundles under /assets/. The *source* index.html names
# /src/main.tsx, so this is what tells a published build from an unbuilt tree synced by mistake.
grep -q '/assets/' "$body_path" \
  || fail "the SPA is a built bundle" "index.html references nothing under /assets/ — an unbuilt tree was published; run scripts/deploy-spa.sh"
pass "the SPA is served at ${base_url}/"

# 2 — The origin lock, from the one vantage point that can prove it: outside CloudFront's ranges.
#     ⚠️ The security group drops the packet at TCP, so this *times out* rather than being
#     answered. That is why the wait is bounded and why timeout-or-refused is the pass. A 403 is
#     NOT a pass: it is the listener's default action, so it proves the request reached the load
#     balancer and the security-group half of the lock is open.
#
#     ⚠️ It is a raw TCP probe (`telnet://`), not the HTTPS request it looks like it should be,
#     because the fact being asserted is "the handshake never completes" and an HTTPS request
#     cannot report that. curl's connect phase is TCP and TLS together: when the phase as a whole
#     runs out of time it exits 28 with `time_connect` still at zero even though the socket was
#     accepted — verified against a listener that accepts and then says nothing — so an origin
#     that admits the connection and stalls in TLS would be indistinguishable from a dropped
#     packet. With `telnet://` the connect phase *is* the socket: `time_connect` is recorded the
#     moment TCP completes, and a timeout with a recorded connect is a reached origin, not a lock.
#     Once reached, the HTTPS request is made after all, purely to name in the failure how far it
#     got. A host:port in ORIGIN_HOSTNAME is honoured; a bare host is probed on 443.
step "Direct access to ${ORIGIN_HOSTNAME} is refused (catches: the origin is reachable without going through CloudFront)"
origin_endpoint="$ORIGIN_HOSTNAME"
[[ "$origin_endpoint" == *:* ]] || origin_endpoint="${origin_endpoint}:443"
origin_rc=0
origin_connect="$(curl -sS -o /dev/null -w '%{time_connect}' "telnet://${origin_endpoint}" \
  --connect-timeout "$ORIGIN_TIMEOUT" --max-time "$ORIGIN_TIMEOUT" </dev/null 2>"${workdir}/curl-err")" || origin_rc=$?
never_connected='^0(\.0+)?$'
if [[ ! "$origin_connect" =~ $never_connected ]]; then
  # TCP completed, so the security group admitted this address and the assertion has already
  # failed whatever curl's exit code says. The request that follows is only for the diagnostic.
  if http GET "https://${ORIGIN_HOSTNAME}/api/health" --connect-timeout "$ORIGIN_TIMEOUT" --max-time "$ORIGIN_TIMEOUT"; then
    origin_answer="TCP was accepted and it answered ${status}. Even a 403 is a finding: that comes from the listener's default action, so the request reached the load balancer and the security group is admitting more than CloudFront's origin-facing prefix list"
  else
    origin_answer="TCP was accepted after ${origin_connect}s and the HTTPS request then failed ($(curl_failed)). A stalled or broken handshake is not a lock: the security group already admitted this address"
  fi
  fail "${ORIGIN_HOSTNAME} does not accept connections from here" "$origin_answer"
fi
case "$origin_rc" in
  28) if grep -q 'Resolving timed out' "${workdir}/curl-err"; then
        fail "${ORIGIN_HOSTNAME} resolves" \
          "DNS did not answer within ${ORIGIN_TIMEOUT}s, so nothing was probed. That is a resolver problem on this side, not a verdict on the origin — re-run."
      fi
      pass "no TCP connection in ${ORIGIN_TIMEOUT}s — dropped at the security group, as it should be" ;;
  7)  pass "the connection was refused — nothing is listening to anyone but CloudFront" ;;
  6)  fail "${ORIGIN_HOSTNAME} resolves" \
        "DNS does not know the name. Either the app stack's origin record is missing — /api/* then returns an origin error from the edge and every assertion below would fail — or the base URL is not the apex this origin belongs to, in which case set ORIGIN_HOSTNAME." ;;
  *)  fail "the direct-origin probe fails by timing out or being refused" \
        "curl exited ${origin_rc} before TCP completed: $(tr -d '\n' <"${workdir}/curl-err" | cut -c1-200)" ;;
esac

# 3 — The port the target group depends on silently. It is the cheapest proof that a task is
#     running, that the listener rule still carries the right header, and that the container is
#     listening where the target group expects — none of which appears in any log when it is wrong.
step "GET /api/health returns 200 (catches: the container port, the listener rule, or a redirect the load balancer will loop on)"
if ! http GET "$base_url/api/health"; then
  fail "GET /api/health answers" "$(curl_failed)"
fi
# ⚠️ Exactly 200, and redirects are deliberately not followed, so a 307 shows as a 307. That is the
# one answer this path most needs to reject: the target group matches `200` alone, so a redirect
# here means `UseHttpsRedirection()` has crept back into the API and every health check from the
# load balancer is in a loop the application's own logs say nothing about.
[[ "$status" == "200" ]] || fail "GET /api/health returns 200" \
  "returned ${status}. 307 means UseHttpsRedirection() is back in Program.cs and every load-balancer health check is looping. 502/503 means no healthy target: the task is not running, or the target group's port or health path does not match the container. 403 means the listener rule's header no longer matches CloudFront's."
pass "the origin answers 200 through the public site"

# 4 — Registration, and the cookie attributes read **off the raw Set-Cookie header**.
#     ⚠️ curl's cookie jar does not store SameSite at all, and a jar cannot distinguish "no Domain
#     attribute" from "Domain=<the host we asked>". Both distinctions are exactly what is being
#     asserted, so this reads the header text and never the jar.
step "POST /api/auth/register returns 201 with a correctly scoped session cookie (catches: a cookie the browser will refuse or leak)"
if ! http POST "$base_url/api/auth/register" \
  -H 'Content-Type: application/json' --data "$(credentials "$email_a")" \
  -c "$jar_a"; then
  fail "POST /api/auth/register answers" "$(curl_failed)"
fi
[[ "$status" == "201" ]] || fail "POST /api/auth/register returns 201" \
  "returned ${status}, body: $(head -c 300 "$body_path")"

user_id_a="$(json '.id')"
[[ -n "$user_id_a" && "$user_id_a" != "null" ]] || fail "register returns the new user" "no id in $(head -c 300 "$body_path")"

set_cookie="$(header set-cookie | grep '^compass_auth=' | head -n 1 || true)"
[[ -n "$set_cookie" ]] || fail "the 201 carries a compass_auth cookie" \
  "no Set-Cookie for compass_auth. CloudFront's /api/* behaviour is stripping response cookies — the SPA will render and every authenticated call will 401."
grep -qi '; *HttpOnly' <<<"$set_cookie" || fail "the session cookie is HttpOnly" "Set-Cookie: ${set_cookie}"
grep -qi '; *Secure' <<<"$set_cookie" || fail "the session cookie is Secure" "Set-Cookie: ${set_cookie}"
grep -qi '; *SameSite=Lax' <<<"$set_cookie" || fail "the session cookie is SameSite=Lax" \
  "Set-Cookie: ${set_cookie}. SameSite=Lax is the whole CSRF defence (ADR 0007); there is no antiforgery token behind it."

# The apex, asserted as *scope* rather than as a literal attribute. No Domain attribute is the
# correct expression of it: the browser then scopes the cookie host-only to the name it asked,
# which is the apex, and it is what the app deliberately does not set. A Domain naming the origin
# host is the failure being hunted — the browser drops such a cookie outright, and the symptom is
# a login that appears to succeed and a session that never exists.
cookie_domain="$(sed -n 's/.*; *[Dd]omain= *\([^;]*\).*/\1/p' <<<"$set_cookie" | tr -d ' ')"
if [[ -z "$cookie_domain" ]]; then
  pass "HttpOnly, Secure, SameSite=Lax, and host-only — so scoped to ${apex}"
elif [[ "${cookie_domain#.}" == "$apex" ]]; then
  pass "HttpOnly, Secure, SameSite=Lax, Domain=${cookie_domain}"
else
  fail "the session cookie is scoped to ${apex}" \
    "Domain=${cookie_domain}. A browser refuses a cookie for a domain it did not ask, so the session silently never exists."
fi

# 5 — The big one. Everything above can be green while this is red, and this is where a stripped
#     *request* cookie surfaces: CloudFront drops cookies from origin requests by default, and the
#     result is a site that renders perfectly and 401s on every authenticated call.
step "GET /api/auth/me returns 200 with the cookie (catches: CloudFront stripping cookies — the SPA renders and every authenticated call 401s)"
if ! http GET "$base_url/api/auth/me" -b "$jar_a" -c "$jar_a"; then
  fail "GET /api/auth/me answers" "$(curl_failed)"
fi
[[ "$status" == "200" ]] || fail "GET /api/auth/me returns 200 for a signed-in caller" \
  "returned ${status}. The cookie was set and sent, so the request arrived without it: the /api/* behaviour's origin request policy is not forwarding cookies."
[[ "$(json '.email')" == "$email_a" ]] || fail "the session identifies the user who registered" \
  "expected ${email_a}, got $(json '.email')"
pass "the session round-trips through CloudFront as ${email_a}"

# 6 — A second identity in a second jar. One session proves cookies flow; two prove they are not
#     *shared*, which is the failure a cache in front of an authenticated path produces. The
#     `X-Cache` check is the only cheap witness for it, so it is asserted positively here — absent
#     or Hit both fail — while `refuse_cache_hit` rejects a Hit on every other /api/* response.
step "A second user in a second cookie jar sees themselves, on a cache miss (catches: cache poisoning — one user's response served to another)"
if ! http POST "$base_url/api/auth/register" \
  -H 'Content-Type: application/json' --data "$(credentials "$email_b")" \
  -c "$jar_b"; then
  fail "registering a second user answers" "$(curl_failed)"
fi
[[ "$status" == "201" ]] || fail "registering a second user returns 201" "returned ${status}, body: $(head -c 300 "$body_path")"

if ! http GET "$base_url/api/auth/me" -b "$jar_b" -c "$jar_b"; then
  fail "the second user's session check answers" "$(curl_failed)"
fi
[[ "$status" == "200" ]] || fail "the second user's session check returns 200" "returned ${status}"
me_b="$(json '.email')"
[[ "$me_b" != "$email_a" ]] || fail "the second user is not served the first user's response" \
  "asked as ${email_b} and was answered as ${email_a} — an authenticated response is being cached and replayed"
[[ "$me_b" == "$email_b" ]] || fail "the second user sees themselves" "expected ${email_b}, got ${me_b}"

x_cache="$(header x-cache)"
[[ -n "$x_cache" ]] || fail "the response reports a CloudFront cache decision" \
  "no X-Cache header, so this response did not come through CloudFront and the cache assertion below is unproven"
[[ "$x_cache" == *Miss* ]] || fail "the session check is a cache miss" \
  "X-Cache: ${x_cache} — the /api/* behaviour must use CachingDisabled"
pass "${email_b} sees themselves, X-Cache: ${x_cache}"

# 7 — One write, three proofs. There is no cheaper way to learn any of them: a write reaching
#     Postgres means the migration task ran against the database the service is talking to, that
#     `Trust Server Certificate=true` still holds against RDS's certificate, and that both database
#     secrets resolved. All three fail as a 500 that names none of them. The figures are the vectors
#     file's `pe-base-5y`, so the outputs that come back are known to the digit: X is (55/51)^5.
#     Reading it back waits for assertion 11, because a read also asks the providers.
step "POST /api/projections returns 201 with recomputed outputs (catches: migrations did not run, certificate trust, or an unresolved secret)"
saved_growth="0.1"
projection="$(jq -nc --arg ticker "$TICKER" --argjson cik "$TICKER_CIK" --argjson growth "$saved_growth" '{
  ticker: $ticker, companyName: "Apple Inc.", cik: $cik,
  baseFacts: {currentPrice: 40, ttmRevenue: 1000000000, dilutedShares: 100000000},
  scenarios: [{name: "base", growthRate: $growth, futureNetMargin: 0.2, exitMultiple: {kind: "pe", value: 20}, dilutionRate: 0.02, horizon: 5}]
}')"
if ! http POST "$base_url/api/projections" \
  -H 'Content-Type: application/json' --data "$projection" \
  -b "$jar_a" -c "$jar_a"; then
  fail "POST /api/projections answers" "$(curl_failed)"
fi
[[ "$status" == "201" ]] || fail "POST /api/projections returns 201" \
  "returned ${status}, body: $(head -c 300 "$body_path"). A 500 here is the database: the migration never ran, RDS's certificate is not trusted, or DB_USERNAME/DB_PASSWORD did not resolve."
x="$(json '.scenarios[0].outputs.x')"
[[ "$(jq -n --arg x "$x" '($x | tonumber? // 0) as $x | ($x - 1.4586885265391779 | fabs) < 1e-9')" == "true" ]] \
  || fail "the save answers with the outputs the API computed" "expected X 1.4586885265391779, got ${x:-nothing} in $(head -c 300 "$body_path")"
pass "the projection for ${TICKER} was saved, X ${x}"

# 8 — The signed-out answer the SPA can actually act on. Identity's default is a 302 to
#     /Account/Login, which a `fetch` follows into an HTML page and reports as a confusing parse
#     error rather than as "you are signed out" (ADR 0007). The absent Location header is the
#     assertion; the 401 alone would not catch a redirect that also carried one.
step "An unauthenticated call returns 401 with no Location header (catches: a redirect to a login page an SPA cannot act on)"
if ! http GET "$base_url/api/auth/me"; then
  fail "the signed-out session check answers" "$(curl_failed)"
fi
[[ "$status" == "401" ]] || fail "GET /api/auth/me returns 401 with no cookie" "returned ${status}"
location="$(header location)"
[[ -z "$location" ]] || fail "the 401 carries no Location header" \
  "Location: ${location} — the cookie handler's OnRedirectToLogin is back to Identity's default"
pass "401, no redirect"

# 9 — The first call that leaves AWS, and the only place the two providers are asked for real:
#     every test runs on the stub ports (ADR 0010). ⚠️ Against a local API this FAILS, and should:
#     with no contact address and no key the ports are stubs, and the stub's AAPL is a made-up
#     company with CIK 1. A deployed task cannot start on stubs, so there a red line is a provider.
#     A 503 is EDGAR — the contact address, or the SEC refusing the task's address. A null price
#     under a 200 is Finnhub — the key's secret holds no value, or the wrong one.
step "GET /api/tickers/${TICKER} returns base facts from the real providers (catches: an unset Finnhub key, an EDGAR contact the SEC refuses, or a task running on stubs)"
if ! http GET "$base_url/api/tickers/${TICKER}" -b "$jar_a" -c "$jar_a"; then
  fail "the ticker lookup answers" "$(curl_failed)"
fi
[[ "$status" == "200" ]] || fail "GET /api/tickers/${TICKER} returns 200" \
  "returned ${status}, body: $(head -c 300 "$body_path"). A 503 is the fundamentals source: check EDGAR_CONTACT_EMAIL on the task, and the API's log for what the SEC answered."
[[ "$(json '.cik')" == "$TICKER_CIK" ]] || fail "the company is the SEC's, not the stub's" \
  "expected CIK ${TICKER_CIK}, got $(json '.cik') ($(json '.companyName')) — the API is on its stub fundamentals source, which a deployed task never is"
[[ "$(json '.missing | length')" == "0" ]] || fail "every base fact was fetched" \
  "missing: $(json '.missing | join(", ")') — a missing currentPrice is Finnhub: the secret from the foundation stack has no value, or not the key's"
[[ "$(json '[.baseFacts.currentPrice, .baseFacts.ttmRevenue, .baseFacts.dilutedShares] | all(. != null and . > 0)')" == "true" ]] \
  || fail "the base facts are positive figures" "got $(json '.baseFacts | tostring')"
figures_to="$(json '.baseFacts.figuresTo')"
[[ "$figures_to" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}$ ]] || fail "the base facts carry their figures-to date" "got ${figures_to}"
[[ "$(json '.scenarios | map(.name) | join(",")')" == "bear,base,bull" ]] || fail "three scenarios are seeded from the filed history" \
  "got $(json '.scenarios | tostring' | head -c 300)"
live_price="$(json '.baseFacts.currentPrice')"
pass "$(json '.companyName') at ${live_price}, figures to ${figures_to}"

# 10 — Suggest and Review are switched on: the task holds a Claude key. Read from the availability
#      endpoint, which never reaches the model, and never by asking for a Suggestion — that would
#      spend money and one of the user's requests on every run (#134). Without a key the API still
#      starts and only reports the feature off (ADR 0012), so nothing earlier would notice.
step "GET /api/ai/${TICKER}/availability reports Suggest and Review as configured (catches: the Claude key's secret not reaching the task)"
if ! http GET "$base_url/api/ai/${TICKER}/availability" -b "$jar_a" -c "$jar_a"; then
  fail "the AI availability read answers" "$(curl_failed)"
fi
[[ "$status" == "200" ]] || fail "GET /api/ai/${TICKER}/availability returns 200" "returned ${status}, body: $(head -c 300 "$body_path")"
[[ "$(json '.configured')" == "true" ]] || fail "Suggest and Review are configured" \
  "configured is $(json '.configured') — the task has no Claude:ApiKey: the Claude__ApiKey secret is not in the task definition, or holds nothing"
pass "configured, $(json '.remaining') of $(json '.dailyLimit') requests left today"

# 11 — What assertion 7 wrote, read back the way the calculator page reads it: the saved
#      assumptions over live base facts. The price is the lookup's, not the 40 the save was
#      computed against, which is the proof that no base fact was stored. The second user's 404 is
#      the owner scoping, on the one route where a leak would show another user's thesis.
step "GET /api/projections/${TICKER} returns the saved assumptions over live base facts, to its owner only (catches: a projection that does not reload, a stored base fact, or one user's projection served to another)"
if ! http GET "$base_url/api/projections/${TICKER}" -b "$jar_a" -c "$jar_a"; then
  fail "reading the projection answers" "$(curl_failed)"
fi
[[ "$status" == "200" ]] || fail "GET /api/projections/${TICKER} returns 200" "returned ${status}, body: $(head -c 300 "$body_path")"
[[ "$(json '.scenarios | map(.name) | join(",")')" == "base" && "$(json '.scenarios[0].growthRate')" == "$saved_growth" ]] \
  || fail "the saved assumptions read back" "expected one base scenario growing at ${saved_growth}, got $(json '.scenarios | tostring' | head -c 300)"
[[ "$(json '.baseFacts.currentPrice')" == "$live_price" ]] || fail "the base facts are live, not the ones the save was computed against" \
  "expected the lookup's price ${live_price}, got $(json '.baseFacts.currentPrice'); unavailable: $(json '.baseFactsUnavailable')"

if ! http GET "$base_url/api/projections/${TICKER}" -b "$jar_b" -c "$jar_b"; then
  fail "the second user's read answers" "$(curl_failed)"
fi
[[ "$status" == "404" ]] || fail "the projection is a 404 to the second user" \
  "returned ${status} to ${email_b}, who has saved nothing: $(head -c 300 "$body_path")"
pass "${email_a}'s assumptions over a live price of ${live_price}; a 404 to ${email_b}"

# 12 — The list the landing page and My projections both read. It is answered from the database
#      alone, so it is the one projection route a wrong owner filter would leak through *wholesale*:
#      every user's tickers, not one. The second user, who has saved nothing, must see nothing.
step "GET /api/projections lists the saved projection to its owner only (catches: a list route that is missing, or one that is not scoped to the caller)"
if ! http GET "$base_url/api/projections" -b "$jar_a" -c "$jar_a"; then
  fail "listing projections answers" "$(curl_failed)"
fi
[[ "$status" == "200" ]] || fail "GET /api/projections returns 200" "returned ${status}, body: $(head -c 300 "$body_path")"
[[ "$(json 'map(.ticker) | join(",")')" == "$TICKER" ]] || fail "the owner's list is the one projection they saved" \
  "expected [${TICKER}], got $(json 'map(.ticker) | tostring')"

if ! http GET "$base_url/api/projections" -b "$jar_b" -c "$jar_b"; then
  fail "the second user's list answers" "$(curl_failed)"
fi
[[ "$status" == "200" ]] || fail "the second user's list returns 200" "returned ${status}"
[[ "$(json 'tojson')" == "[]" ]] || fail "the second user's list is an empty array" \
  "${email_b} has saved nothing and was answered $(head -c 300 "$body_path") — the list is not scoped to the caller, or is not the array the contract promises"
pass "${email_a} lists ${TICKER}; ${email_b} lists nothing"

# 13 — The first DELETE of the run.
#      ⚠️ CloudFront answers a method its behaviour does not allow with a 403 of its own, before the
#      origin sees it — so a narrowed `allowed_methods` on /api/* looks exactly like an authorisation
#      bug. The second user tries first: a 404 there is the owner scoping on the route that destroys.
step "DELETE /api/projections/${TICKER} returns 204 to its owner and 404 to anyone else (catches: CloudFront refusing DELETE, or one user deleting another's projection)"
if ! http DELETE "$base_url/api/projections/${TICKER}" -b "$jar_b" -c "$jar_b"; then
  fail "the second user's delete answers" "$(curl_failed)"
fi
[[ "$status" == "404" ]] || fail "the projection is a 404 to the second user's delete" \
  "returned ${status} to ${email_b}, who owns nothing: $(head -c 300 "$body_path"). This is the first DELETE of the run, so a 403 with no ProblemDetails is CloudFront: the /api/* behaviour's allowed_methods no longer include DELETE."

if ! http DELETE "$base_url/api/projections/${TICKER}" -b "$jar_a" -c "$jar_a"; then
  fail "deleting the projection answers" "$(curl_failed)"
fi
[[ "$status" == "204" ]] || fail "DELETE /api/projections/${TICKER} returns 204" \
  "returned ${status}, body: $(head -c 300 "$body_path")"
pass "a 404 to ${email_b}, then a 204 to ${email_a}"

# 14 — The 204 is the API's word; this is the database's. A delete that answered without removing
#      the row would leave the projection on the landing page and in My projections after the toast
#      said it was gone.
step "The list is empty after the delete (catches: a delete that answers 204 and leaves the row)"
if ! http GET "$base_url/api/projections" -b "$jar_a" -c "$jar_a"; then
  fail "listing projections after the delete answers" "$(curl_failed)"
fi
[[ "$status" == "200" ]] || fail "GET /api/projections returns 200 after the delete" "returned ${status}"
[[ "$(json 'tojson')" == "[]" ]] || fail "the owner's list is an empty array" "answered: $(head -c 300 "$body_path")"
pass "${email_a} lists nothing"

# 15 — The calculator's read is the other way a projection comes back: reopening the ticker. It
#      must now answer as it would for a ticker never saved, which is what puts the calculator back
#      on the lookup's seeded scenarios rather than on the deleted assumptions.
step "GET /api/projections/${TICKER} returns 404 after the delete (catches: the calculator reopening a deleted projection)"
if ! http GET "$base_url/api/projections/${TICKER}" -b "$jar_a" -c "$jar_a"; then
  fail "reading the deleted projection answers" "$(curl_failed)"
fi
[[ "$status" == "404" ]] || fail "the deleted projection is a 404 to its former owner" \
  "returned ${status}: $(head -c 300 "$body_path")"
pass "404"

# The running task ARNs of the service, or a failed assertion. ⚠️ A failed `list-tasks` is reported
# as what it is and never folded into "found none": an expired session, a missing ecs:ListTasks
# permission and throttling all fail the command, and each would otherwise be blamed on the cluster
# and service arguments — the one cause a failed command does not point at. "Found none" is reserved
# for a command that succeeded and had nothing to list. Runs in a command substitution, so `fail`
# exits only the subshell: callers append `|| exit 1` to make the exit the run's.
running_tasks() {
  local what="$1" arns
  if ! arns="$(aws ecs list-tasks --cluster "$cluster" --service-name "$service" \
      --desired-status RUNNING --query 'taskArns' --output text 2>"${workdir}/aws-err")"; then
    fail "$what" "list-tasks failed on ${service}/${cluster}: $(tr -d '\n' <"${workdir}/aws-err" | cut -c1-300)"
  fi
  [[ -n "$arns" && "$arns" != "None" ]] \
    || fail "$what" "list-tasks succeeded and found no running task on ${service}/${cluster} — check the cluster and service arguments"
  printf '%s' "$arns"
}

# 16 — The most expensive assertion, and the last, because it is the only one that changes the deployment.
#
#     A forced deployment starts a *second* task before the first is stopped — the service runs at
#     desired count 1 with ECS's default minimum-healthy 100% — so the session issued by the old
#     task has to be decrypted by a task that never saw it. That is only possible if the Data
#     Protection key ring is the shared one in Postgres (ADR 0007). Left in memory, every
#     deployment silently signs everyone out, and nothing anywhere reports it.
#
#     The task ARN is compared before and after so a deployment that rolled nothing cannot pass by
#     re-checking a session against the very task that issued it.
step "The session survives a deployment (catches: an in-memory key ring — every deploy silently signs everyone out)"
before="$(running_tasks "the service has a running task to replace")" || exit 1

echo "  forcing a new deployment of ${service}..."
aws ecs update-service --cluster "$cluster" --service "$service" --force-new-deployment >/dev/null \
  || fail "the service accepts a forced deployment" "update-service failed on ${service}/${cluster}"

echo "  waiting for the service to stabilise (this takes a few minutes)..."
aws ecs wait services-stable --cluster "$cluster" --services "$service" \
  || fail "the service reaches a steady state after the deployment" \
    "the waiter gave up or the deployment circuit breaker tripped. The reason is in the stopped task's status (aws ecs describe-tasks), not in the log group, if the container never ran."

after="$(running_tasks "the service is running a task after the deployment")" || exit 1
[[ "$after" != "$before" ]] || fail "the deployment actually replaced the task" \
  "the same task is running as before, so re-checking the session would prove nothing about a new one"

if ! http GET "$base_url/api/auth/me" -b "$jar_a" -c "$jar_a"; then
  fail "the session check answers after the deployment" "$(curl_failed)"
fi
[[ "$status" == "200" ]] || fail "the session survives a deployment" \
  "returned ${status} from a task that did not issue the cookie. The Data Protection key ring is not the shared one in Postgres, so every deployment signs every user out."
[[ "$(json '.email')" == "$email_a" ]] || fail "the surviving session is still the same user" \
  "expected ${email_a}, got $(json '.email')"
pass "the cookie issued before the deployment is still valid on the new task"

printf '\n\033[32mAll %d assertions passed.\033[0m %s is working.\n' "$assertion" "$base_url"
printf 'The two users were left behind: teardown is the cleanup (terraform -chdir=infra/app destroy).\n'
