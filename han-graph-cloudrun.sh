#!/usr/bin/env bash
# Manage HAN-GRAPH on Google Cloud Run.
# Run in Google Cloud Shell with Bash, gcloud, curl, and Python 3.
# For usage, run bash han-graph-cloudrun.sh help.
#
# Set HAN_GRAPH_DB_BACKEND=firestore to persist accounts on Cloud Run.

set -Eeuo pipefail

PROJECT_ID="${PROJECT_ID:-han-graph}"
SERVICE="${SERVICE:-han-graph}"
REGION="${REGION:-asia-northeast3}"
PORT="${PORT:-18080}"
MEMORY="${MEMORY:-1Gi}"
CPU="${CPU:-1}"
MIN_INSTANCES="${MIN_INSTANCES:-0}"
MAX_INSTANCES="${MAX_INSTANCES:-1}"
CONCURRENCY="${CONCURRENCY:-20}"

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
if [[ -n "${HAN_GRAPH_DIR:-}" ]]; then
  REPO_DIR="$HAN_GRAPH_DIR"
elif [[ -f "$SCRIPT_DIR/Dockerfile" && -d "$SCRIPT_DIR/src" ]]; then
  REPO_DIR="$SCRIPT_DIR"
else
  REPO_DIR="$HOME/han-graph"
fi

info() { printf '\n[INFO] %s\n' "$*"; }
warn() { printf '\n[WARN] %s\n' "$*" >&2; }
die()  { printf '\n[ERROR] %s\n' "$*" >&2; exit 1; }

usage() {
  cat <<'HELP'
Manage HAN-GRAPH on Google Cloud Run

Usage
  bash han-graph-cloudrun.sh <command> [options]

Common commands
  deploy                 Build from source and deploy to Cloud Run
  update                 Pull from GitHub unless tracked files have local changes
  update-deploy          Update the source, then deploy
  status                 Show the Cloud Run service details and URL
  check                  Check HTTP responses for the home page, privacy policy,
                         stats API, and session API
  beta-check             Check the live signup mode, privacy policy version,
                         and Firestore configuration
  logs [count]           Show recent Cloud Run log entries (default 50)
  url                    Print the default Cloud Run service URL

Setup and recovery
  project                Show the default gcloud project and the script's target
  clone                  Clone the GitHub repository if it is missing
  billing                Check the project's billing account link
  setup                  Enable the Cloud Run, Cloud Build, and Artifact Registry APIs
  fix-iam                Restore IAM roles for the Cloud Build service accounts
  public                 Disable the Cloud Run Invoker IAM check to allow public access

Other commands
  domain-check [domain]  Check a custom domain (default han-graph.cloud.run)
  domain [domain]        Map a custom domain (default han-graph.cloud.run)
  domains                List current custom domain mappings
  source-status          Show the Git working tree status
  help                   Print this help

Environment variables and defaults
  PROJECT_ID=han-graph          SERVICE=han-graph
  REGION=asia-northeast3        PORT=18080
  MEMORY=1Gi                   CPU=1
  MIN_INSTANCES=0               MAX_INSTANCES=1
  CONCURRENCY=20                HAN_GRAPH_DIR=<repository directory>
  HAN_GRAPH_GOOGLE_CLIENT_ID=<Google web client ID> (omit to keep the service setting)
  HAN_GRAPH_DB_BACKEND=firestore (set on first deploy, omit later to keep the setting)
  HAN_GRAPH_SIGNUP_MODE=open, invite, or closed
  HAN_GRAPH_BETA_INVITE_SECRET=<secret-name>:<version> (invite code in Secret Manager)
  GOOGLE_CLOUD_PROJECT=$PROJECT_ID   FIRESTORE_DATABASE_ID=(default)

  HAN_GRAPH_DIR defaults to the script directory when it contains the repository,
  or ~/han-graph otherwise.

Examples
  bash han-graph-cloudrun.sh deploy
  bash han-graph-cloudrun.sh logs 100
  bash han-graph-cloudrun.sh domain han-graph.cloud.run

Notes
  1) setup, fix-iam, deploy, public, and domain change cloud resources.
  2) Builds, storage, and data transfer may incur charges.
  3) Local files on Cloud Run are ephemeral. Create the Firestore database
     in advance and grant the runtime service account access to its data.
HELP
}

require_command() {
  command -v "$1" >/dev/null 2>&1 || die "Command '$1' is missing. Run this script in Google Cloud Shell."
}

require_cloud() { require_command gcloud; }

cloud() { gcloud --project="$PROJECT_ID" "$@"; }

project_info() {
  require_cloud
  local active=""
  active="$(gcloud config get-value project 2>/dev/null)" || true
  printf 'Default gcloud project: %s\n' "${active:-unset}"
  printf 'Target project: %s\n' "$PROJECT_ID"
  printf 'Service / region: %s / %s\n' "$SERVICE" "$REGION"
  if [[ "$active" != "$PROJECT_ID" ]]; then
    warn "The default gcloud project differs from the target. This script targets PROJECT_ID=$PROJECT_ID."
  fi
}

clone_repo() {
  require_command git
  if [[ -f "$REPO_DIR/Dockerfile" && -d "$REPO_DIR/src" ]]; then
    info "Repository already exists at $REPO_DIR"
    return 0
  fi
  if [[ -e "$REPO_DIR" ]]; then
    die "The path $REPO_DIR already exists and does not contain a HAN-GRAPH repository."
  fi
  info "Cloning HAN-GRAPH into $REPO_DIR"
  git clone 'https://github.com/elecbug/han-graph.git' "$REPO_DIR"
}

require_repo() {
  [[ -f "$REPO_DIR/Dockerfile" && -d "$REPO_DIR/src" && -d "$REPO_DIR/dataset" ]] ||
    die "Could not find the HAN-GRAPH repository at $REPO_DIR. Run 'git clone https://github.com/elecbug/han-graph.git' or set HAN_GRAPH_DIR."
}

project_number() {
  cloud projects describe "$PROJECT_ID" --format='value(projectNumber)'
}

billing() {
  require_cloud
  info "Checking the billing account link for $PROJECT_ID"
  cloud beta billing projects describe "$PROJECT_ID" \
    --format='yaml(projectId,billingAccountName,billingEnabled)'
}

setup() {
  require_cloud
  info "Enabling APIs for $PROJECT_ID"
  local bill
  bill="$(cloud beta billing projects describe "$PROJECT_ID" --format='value(billingEnabled)' 2>/dev/null)" ||
    die "Could not read the billing status. Check https://console.cloud.google.com/billing/projects"
  case "$bill" in
    True|true) ;;
    *) die "Link an active billing account to this project at https://console.cloud.google.com/billing/projects" ;;
  esac
  cloud services enable \
    run.googleapis.com \
    cloudbuild.googleapis.com \
    artifactregistry.googleapis.com
  info "APIs enabled."
}

fix_iam() {
  require_cloud
  local number agent builder
  number="$(project_number)"
  [[ "$number" =~ ^[0-9]+$ ]] || die "Could not read the project number."

  info "Ensuring the Cloud Build service agent exists"
  cloud beta services identity create \
    --service=cloudbuild.googleapis.com \
    --project="$PROJECT_ID"

  agent="service-${number}@gcp-sa-cloudbuild.iam.gserviceaccount.com"
  cloud projects add-iam-policy-binding "$PROJECT_ID" \
    --member="serviceAccount:${agent}" \
    --role='roles/cloudbuild.serviceAgent' \
    --format=none --quiet

  info "Looking up the default Cloud Build service account"
  builder="$(cloud builds get-default-service-account \
    --region="$REGION" \
    --format='value(serviceAccountEmail)')"
  builder="${builder##*/}"
  [[ "$builder" == *@* ]] ||
    die "Could not identify the default build account. Check the default service account settings in Cloud Build."
  printf 'Build account: %s\n' "$builder"
  cloud projects add-iam-policy-binding "$PROJECT_ID" \
    --member="serviceAccount:${builder}" \
    --role='roles/run.builder' \
    --format=none --quiet

  info "Build service account permissions configured."
  info "If you see a serviceusage.services.use error, check whether the deploying account has the Service Usage Consumer role."
}

# Forward explicitly supported public deployment settings.
deploy_setting() {
  local key="$1"
  if [[ -v "$key" ]]; then
    printf '%s' "${!key}"
    return
  fi
  [[ -f "$REPO_DIR/.env" ]] || return 0
  python3 - "$key" "$REPO_DIR/.env" <<'PY'
import re
import shlex
import sys

key, path = sys.argv[1:]
assignment = re.compile(r"^\s*(?:export\s+)?" + key + r"\s*=\s*(.*)$")
value = ""
with open(path, encoding="utf-8") as source:
    for line in source:
        match = assignment.match(line)
        if match:
            parts = shlex.split(match[1], comments=True)
            if len(parts) > 1:
                sys.exit(f"Invalid value for {key} in .env")
            value = parts[0] if parts else ""
print(value, end="")
PY
}

deploy() {
  require_cloud
  require_repo
  local -a db_args=()
  local backend db_project database google_client_id signup_mode invite_secret
  local -a settings=()
  backend="$(deploy_setting HAN_GRAPH_DB_BACKEND)"
  case "$backend" in
    firestore)
      db_project="$(deploy_setting GOOGLE_CLOUD_PROJECT)"
      database="$(deploy_setting FIRESTORE_DATABASE_ID)"
      settings+=("HAN_GRAPH_DB_BACKEND=firestore" "GOOGLE_CLOUD_PROJECT=${db_project:-$PROJECT_ID}" "FIRESTORE_DATABASE_ID=${database:-(default)}")
      ;;
    file)
      die "Accounts and feedback on Cloud Run need persistent storage. Set HAN_GRAPH_DB_BACKEND=firestore."
      ;;
    "") ;;
    *) die "Set HAN_GRAPH_DB_BACKEND=firestore for Cloud Run deployments." ;;
  esac
  signup_mode="$(deploy_setting HAN_GRAPH_SIGNUP_MODE)"
  case "$signup_mode" in
    open|closed|invite) settings+=("HAN_GRAPH_SIGNUP_MODE=$signup_mode") ;;
    "") ;;
    *) die "Set HAN_GRAPH_SIGNUP_MODE to open, invite, or closed." ;;
  esac
  invite_secret="$(deploy_setting HAN_GRAPH_BETA_INVITE_SECRET)"
  if [[ -n "$invite_secret" ]]; then
    [[ "$invite_secret" =~ ^[a-zA-Z0-9_-]+:([1-9][0-9]*|latest)$ ]] || die "Specify the invite code secret as name:version."
    db_args+=("--update-secrets=HAN_GRAPH_BETA_INVITE_CODE=$invite_secret")
  fi
  google_client_id="$(deploy_setting HAN_GRAPH_GOOGLE_CLIENT_ID)"
  if [[ -n "$google_client_id" ]]; then
    [[ "$google_client_id" =~ ^[0-9]+-[a-zA-Z0-9_-]+\.apps\.googleusercontent\.com$ ]] || die "Check the format of the Google web client ID."
    settings+=("HAN_GRAPH_GOOGLE_CLIENT_ID=$google_client_id")
  fi
  if (( ${#settings[@]} )); then
    local IFS=,
    db_args+=("--update-env-vars=${settings[*]}")
  fi
  info "Deploying ${PROJECT_ID}/${SERVICE} to Cloud Run in ${REGION}"
  cloud run deploy "$SERVICE" \
    --source="$REPO_DIR" \
    --region="$REGION" \
    --port="$PORT" \
    --memory="$MEMORY" \
    --cpu="$CPU" \
    --min="$MIN_INSTANCES" \
    --max="$MAX_INSTANCES" \
    --concurrency="$CONCURRENCY" \
    "${db_args[@]}" \
    --cpu-throttling \
    --allow-unauthenticated \
    --args="-data,/app/dataset,-accounts,/app/var/accounts.db,-addr,0.0.0.0:${PORT},-secure-cookies,serve"
  info "Deployment complete. Service URL:"
  url
}

update() {
  require_command git
  require_repo
  git -C "$REPO_DIR" rev-parse --is-inside-work-tree >/dev/null 2>&1 ||
    die "Could not find a Git repository at $REPO_DIR."
  if [[ -n "$(git -C "$REPO_DIR" status --porcelain --untracked-files=no)" ]]; then
    die "Tracked files have local changes. Skipping git pull to avoid conflicts. Run git -C '$REPO_DIR' status -sb to review them."
  fi
  info "Pulling changes from GitHub (fast-forward only)"
  git -C "$REPO_DIR" pull --ff-only
}

url() {
  require_cloud
  cloud run services describe "$SERVICE" --region="$REGION" \
    --format='value(status.url)'
}

status() {
  require_cloud
  cloud run services describe "$SERVICE" --region="$REGION" \
    --format='yaml(metadata.name,status.url,status.latestReadyRevisionName,status.traffic)'
}

check() {
  require_command curl
  local service_url path code failed=0
  service_url="$(url)"
  [[ "$service_url" == https://* ]] || die "Could not read the deployed service URL."
  for path in '/' '/privacy' '/api/stats' '/api/auth/session'; do
    if code="$(curl --silent --show-error --location --max-time 60 \
      --output /dev/null --write-out '%{http_code}' "${service_url}${path}")"; then
      printf '%-13s HTTP %s   %s\n' "$path" "$code" "${service_url}${path}"
      [[ "$code" == 2* ]] || failed=1
    else
      warn "Connection failed for ${service_url}${path}"
      failed=1
    fi
  done
  if (( failed != 0 )); then
    warn "Run the 'logs' command to investigate HTTP errors."
    return 1
  fi
}

beta_check() {
  require_cloud
  require_command python3
  check
  local service_url settings backend db_project database
  service_url="$(url)"
  curl --fail --silent --show-error --max-time 20 "$service_url/api/auth/session" |
    python3 -c 'import json, sys
s = json.load(sys.stdin)
if s.get("signup_mode") not in ("closed", "invite", "open") or not s.get("privacy_version"):
    sys.exit("Could not verify the beta signup mode and privacy policy version on the live revision.")
print("Live signup mode:", s["signup_mode"], "/ Privacy policy version:", s["privacy_version"])'
  settings="$(cloud run services describe "$SERVICE" --region="$REGION" --format=json |
    python3 -c 'import json, sys
env = {e["name"]: e.get("value", "") for e in json.load(sys.stdin)["spec"]["template"]["spec"]["containers"][0].get("env", [])}
print(env.get("HAN_GRAPH_DB_BACKEND", "file"), env.get("GOOGLE_CLOUD_PROJECT") or sys.argv[1], env.get("FIRESTORE_DATABASE_ID") or "(default)")' "$PROJECT_ID")"
  read -r backend db_project database <<< "$settings"
  [[ "$backend" == firestore ]] || die "The Cloud Run service template must specify Firestore."
  gcloud firestore databases describe --database="$database" --project="$db_project" --format='table(name,locationId,type)'
}

logs() {
  require_cloud
  local n="${1:-50}"
  [[ "$n" =~ ^[0-9]+$ ]] || die "Enter a positive integer for the log count."
  cloud run services logs read "$SERVICE" --region="$REGION" --limit="$n"
}

public() {
  require_cloud
  warn "Allowing anyone to access the service without signing in to Google."
  cloud run services update "$SERVICE" --region="$REGION" --no-invoker-iam-check
}

validate_domain() {
  local domain="$1" subdomain
  [[ "$domain" == *.cloud.run ]] || die "The custom domain must use the format '<name>.cloud.run'."
  subdomain="${domain%.cloud.run}"
  [[ ${#subdomain} -ge 6 && ${#subdomain} -le 63 && "$subdomain" =~ ^[a-z0-9]([a-z0-9-]*[a-z0-9])?$ ]] ||
    die "Use 6 to 63 lowercase letters, digits, or hyphens for the subdomain. Start and end with a letter or digit."
}

domain_check() {
  require_cloud
  local domain="${1:-han-graph.cloud.run}"
  validate_domain "$domain"
  cloud beta run domain-mappings create \
    --service="$SERVICE" --domain="$domain" --region="$REGION" --dry-run
}

domain_create() {
  require_cloud
  local domain="${1:-han-graph.cloud.run}"
  validate_domain "$domain"
  info "Checking custom domain $domain"
  domain_check "$domain"
  info "Mapping custom domain $domain"
  cloud beta run domain-mappings create \
    --service="$SERVICE" --domain="$domain" --region="$REGION"
}

domains() {
  require_cloud
  cloud beta run domain-mappings list --region="$REGION"
}

source_status() {
  require_repo
  info "Local repository path: $REPO_DIR"
  if command -v git >/dev/null 2>&1; then
    git -C "$REPO_DIR" status --short
  fi
}

main() {
  local cmd="${1:-help}"
  if (( $# > 0 )); then shift; fi
  case "$cmd" in
    help|-h|--help) usage ;;
    project) project_info ;;
    clone) clone_repo ;;
    billing) billing ;;
    setup) setup ;;
    fix-iam) fix_iam ;;
    deploy) deploy ;;
    update) update ;;
    update-deploy) update; deploy ;;
    status) status ;;
    check) check ;;
    beta-check) beta_check ;;
    logs) logs "$@" ;;
    url) url ;;
    public) public ;;
    domain-check) domain_check "$@" ;;
    domain) domain_create "$@" ;;
    domains) domains ;;
    source-status) source_status ;;
    *) warn "Unknown command: $cmd"; usage >&2; exit 2 ;;
  esac
}

main "$@"
