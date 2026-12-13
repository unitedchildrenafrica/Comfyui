#!/usr/bin/env bash
# Startet das Pod-Frontend + Cloudflare Tunnel auf einem Vast.ai- oder RunPod-Pod.
# Idempotent: mehrfach ausführen ist ok (laufende Prozesse werden ersetzt, nicht verdoppelt).
#
# Env (im Pod-Template setzen):
#   APP_PASSWORD        Pflicht – Login-Passwort der App
#   GH_TOKEN            Read-only-Token für das private Repo (Release-Download)
#   CF_TUNNEL_TOKEN     Token des festen Cloudflare Tunnels (sonst Quick Tunnel)
#   SESSION_SECRET      optional – sonst wird einer erzeugt und in DATA_DIR gespeichert
#   DISCORD_WEBHOOK_URL optional – Nachricht, sobald der Pod bereit ist (und Auto-Löschen-Warnung)
#   IDLE_DELETE_HOURS   optional, Standard 3 – Vast-Pod löscht sich nach so vielen Stunden ohne Job (0 = aus)
#   GH_REPO             optional, Standard: unitedchildrenafrica/Comfyui
#   COMFY_URL           optional, Standard: http://127.0.0.1:18188 (Port aus setup.sh)
#   WAIT_FOR_COMFY      optional, Sekunden warten auf ComfyUI vor dem Tunnel-Start (Standard 600, 0 = sofort)
#   DATA_DIR            optional, Standard: /workspace/pod-frontend-data
#   PUBLIC_URL          optional, Standard: https://comfy.comfyusel.uk
#   MODELS_DIR          optional, Standard: /workspace/ComfyUI/models („Modelle laden“ in der App)
#   OUTPUT_DIR          optional, Standard: /workspace/ComfyUI/output (ZIP-Download in der Galerie)
#   CIVITAI_TOKEN, HF_TOKEN  optional – damit die App Modelle per Link laden kann
#
# Server-Modus (App läuft dauerhaft auf eigenem Server, Pod rechnet nur):
#   VPS_URL             z. B. https://comfy.comfyusel.uk – dort meldet sich der Pod an
#   POD_SECRET          gemeinsames Geheimnis mit dem Server (steht in /etc/pod-frontend.env)
#   CF_GPU_TUNNEL_TOKEN optional – fester Tunnel für den Pod, sonst Zufalls-Adresse (Quick Tunnel)
#   GPU_PUBLIC_URL      nur mit CF_GPU_TUNNEL_TOKEN, z. B. https://gpu.comfyusel.uk
#   CF_GPU_TUNNEL_TOKEN_2 + GPU_PUBLIC_URL_2 (auch _3, _4)  optional – weitere feste Tunnel für einen
#                       zweiten Pod, z. B. https://gpu2.comfyusel.uk. Alle Variablen stehen in jedem Pod;
#                       jeder Pod nimmt sich beim Start eine freie Adresse („bilder“-Pods zuerst die zweite).
#                       Sind alle belegt, gibt es die Zufalls-Adresse.
#   POD_KIND            bilder | video | alles – kommt aus setup.sh (gemerkt in /workspace/.pod-kind).
#                       Laufen zwei Pods, macht der „bilder“-Pod die Bilder und der andere die Videos.
#   POD_ID              optional – Kennung des Pods beim Server, Standard: Hostname
#   In diesem Modus wird CF_TUNNEL_TOKEN ignoriert (der Tunnel für die App läuft auf dem Server).
set -euo pipefail

# Vom Terminal lösen: Alles, was dieses Skript im Hintergrund startet, läuft in einer eigenen
# Sitzung weiter – auch wenn das Jupyter-/SSH-Terminal geschlossen wird.
if [ -z "${PF_DETACHED:-}" ] && command -v setsid >/dev/null; then
  export PF_DETACHED=1
  exec setsid --wait bash "$0" "$@"
fi

GH_REPO="${GH_REPO:-unitedchildrenafrica/Comfyui}"
APP_DIR="${APP_DIR:-/opt/pod-frontend}"
LOG_DIR="${LOG_DIR:-/workspace/logs}"
DATA_DIR="${DATA_DIR:-/workspace/pod-frontend-data}"
COMFY_URL="${COMFY_URL:-http://127.0.0.1:18188}"
WAIT_FOR_COMFY="${WAIT_FOR_COMFY:-600}"
PUBLIC_URL="${PUBLIC_URL:-https://comfy.comfyusel.uk}"
PORT="${PORT:-3000}"
MODELS_DIR="${MODELS_DIR:-/workspace/ComfyUI/models}"
OUTPUT_DIR="${OUTPUT_DIR:-/workspace/ComfyUI/output}"
CIVITAI_TOKEN="${CIVITAI_TOKEN:-}"
HF_TOKEN="${HF_TOKEN:-}"
RUN_DIR="/tmp/pod-frontend"

mkdir -p "$LOG_DIR" "$DATA_DIR" "$RUN_DIR"
log() { echo "[pod-frontend] $(date '+%H:%M:%S') $*"; }
# Pod-Leitungen wackeln manchmal (Connection reset) → Netzwerk-Aufrufe automatisch wiederholen
CURL_NET=(--retry 5 --retry-all-errors --retry-delay 3 --connect-timeout 20)

AGENT=0
if [ -n "${VPS_URL:-}" ] && [ -n "${POD_SECRET:-}" ]; then
  AGENT=1
  VPS_URL="${VPS_URL%/}"
  log "Server-Modus: Pod meldet sich bei $VPS_URL an."
fi

if [ -z "${APP_PASSWORD:-}" ]; then
  if [ "$AGENT" = 1 ]; then
    # Im Server-Modus loggt sich niemand direkt auf dem Pod ein
    APP_PASSWORD=$(head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n')
  else
    log "FEHLER: APP_PASSWORD ist nicht gesetzt – ohne Passwort startet die App nicht."
    exit 1
  fi
fi
POD_SECRET="${POD_SECRET:-}"

export DEBIAN_FRONTEND=noninteractive
apt_updated=0
apt_install() {
  if [ "$apt_updated" = 0 ]; then apt-get update -qq; apt_updated=1; fi
  apt-get install -y -qq "$@" >/dev/null
}
command -v curl >/dev/null || apt_install curl ca-certificates
command -v tar >/dev/null || apt_install tar

# --- 1. Node.js 22 ---------------------------------------------------------------
node_major() { node -v 2>/dev/null | sed -E 's/^v([0-9]+).*/\1/' || echo 0; }
if ! command -v node >/dev/null || [ "$(node_major)" -lt 22 ]; then
  log "Installiere Node.js 22 …"
  ARCH=$(uname -m); case "$ARCH" in x86_64) NARCH=x64 ;; aarch64) NARCH=arm64 ;; *) NARCH=$ARCH ;; esac
  NODE_VER=$(curl -fsSL "${CURL_NET[@]}" https://nodejs.org/dist/latest-v22.x/SHASUMS256.txt | grep -oE "node-v22\.[0-9]+\.[0-9]+-linux-${NARCH}\.tar\.xz" | head -1)
  command -v xz >/dev/null || apt_install xz-utils
  curl -fsSL "${CURL_NET[@]}" "https://nodejs.org/dist/latest-v22.x/${NODE_VER}" | tar -xJ -C /usr/local --strip-components=1
fi
log "Node $(node -v)"

# --- 2. cloudflared --------------------------------------------------------------
if ! command -v cloudflared >/dev/null; then
  log "Installiere cloudflared …"
  ARCH=$(uname -m); case "$ARCH" in x86_64) CARCH=amd64 ;; aarch64) CARCH=arm64 ;; *) CARCH=$ARCH ;; esac
  curl -fsSL "${CURL_NET[@]}" -o /usr/local/bin/cloudflared "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-${CARCH}"
  chmod +x /usr/local/bin/cloudflared
fi

# --- 3. Neuestes Release herunterladen -------------------------------------------
download_release() {
  local ipflag="${1:-}"
  local auth=()
  [ -n "${GH_TOKEN:-}" ] && auth=(-H "Authorization: Bearer ${GH_TOKEN}")
  local api="https://api.github.com/repos/${GH_REPO}/releases/tags/latest"
  local asset_url
  asset_url=$(curl -fsSL $ipflag "${CURL_NET[@]}" "${auth[@]}" -H "Accept: application/vnd.github+json" "$api" |
    grep -oE '"url": *"https://api.github.com/repos/[^"]+/releases/assets/[0-9]+"' | head -1 | sed -E 's/.*"(https[^"]+)"/\1/')
  if [ -z "$asset_url" ]; then
    log "Release nicht erreichbar – Netzwerk zu GitHub gestört oder GH_TOKEN fehlt/ungültig"
    return 1
  fi
  curl -fsSL $ipflag "${CURL_NET[@]}" "${auth[@]}" -H "Accept: application/octet-stream" -o "$RUN_DIR/pod-frontend.tar.gz" "$asset_url" || return 1
  rm -rf "${APP_DIR}.new"
  mkdir -p "${APP_DIR}.new"
  tar -xzf "$RUN_DIR/pod-frontend.tar.gz" -C "${APP_DIR}.new"
  rm -rf "${APP_DIR}.old"
  [ -d "$APP_DIR" ] && mv "$APP_DIR" "${APP_DIR}.old"
  mv "${APP_DIR}.new" "$APP_DIR"
  rm -rf "${APP_DIR}.old"
}
log "Lade Release von ${GH_REPO} …"
# Zweiter Versuch nur über IPv4 – bei Vast hakt manchmal die IPv6-Route zu GitHub
if ! download_release && ! { log "Nochmal über IPv4 …"; download_release -4; }; then
  [ -f "$APP_DIR/server.js" ] && log "Nutze vorhandene Version in $APP_DIR" || exit 1
fi
# Das Release bringt dieses Skript mit: für den NÄCHSTEN Lauf übernehmen (neue Datei per mv –
# der laufende Lauf liest seine alte weiter). So kommen Korrekturen auch ohne setup.sh auf den Pod.
SELF=$(readlink -f "${BASH_SOURCE[0]}" 2>/dev/null || true)
if [ -n "$SELF" ] && [ -f "$APP_DIR/start-frontend.sh" ] && bash -n "$APP_DIR/start-frontend.sh" 2>/dev/null && ! cmp -s "$APP_DIR/start-frontend.sh" "$SELF"; then
  if cp "$APP_DIR/start-frontend.sh" "$SELF.new" 2>/dev/null && chmod +x "$SELF.new" && mv "$SELF.new" "$SELF"; then
    log "start-frontend.sh aktualisiert (gilt ab dem nächsten Start)"
  fi
fi

# --- Session-Secret dauerhaft machen (Login überlebt Neustarts) -------------------
if [ -z "${SESSION_SECRET:-}" ]; then
  if [ ! -s "$DATA_DIR/.session_secret" ]; then
    head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n' > "$DATA_DIR/.session_secret"
    chmod 600 "$DATA_DIR/.session_secret"
  fi
  SESSION_SECRET=$(cat "$DATA_DIR/.session_secret")
fi

# Alten Prozess beenden (idempotent). In der pid-Datei steht neben der Nummer die Startzeit des
# Prozesses: Nach einem Stopp/Start des Pods bleibt $RUN_DIR liegen, die Nummern werden aber neu
# vergeben – ohne den Abgleich traf „kill“ dann einen fremden Prozess (z. B. das gerade gestartete ComfyUI).
proc_start() { sed 's/.*) //' "/proc/$1/stat" 2>/dev/null | awk '{print $20}'; }
save_pid() { echo "$2 $(proc_start "$2")" > "$RUN_DIR/$1.pid"; }
stop_pid() {
  local f="$RUN_DIR/$1.pid"
  if [ -f "$f" ]; then
    local pid started kids ours=0
    read -r pid started < "$f" || true
    if [ -n "${pid:-}" ] && [ -d "/proc/$pid" ]; then
      if [ -n "${started:-}" ]; then
        [ "$(proc_start "$pid")" = "$started" ] && ours=1
      # Datei von einer älteren Skript-Version (nur die Nummer): wenigstens prüfen, dass es eine
      # Schleife dieses Skripts ist und nicht dieser Lauf selbst
      elif [ "$pid" != "$$" ] && tr '\0' ' ' < "/proc/$pid/cmdline" 2>/dev/null | grep -q "start-frontend"; then
        ours=1
      fi
    fi
    if [ "$ours" = 1 ]; then
      # Erst die Neustart-Schleife beenden, dann ihre Kinder (sonst startet sie neu)
      kids=$(pgrep -P "$pid" 2>/dev/null || true)
      kill "$pid" 2>/dev/null || true
      [ -n "$kids" ] && kill $kids 2>/dev/null || true
    fi
    rm -f "$f"
  fi
}

# --- 4. App starten (Neustart-Schleife, kein systemd) -----------------------------
stop_pid frontend
pkill -f "node $APP_DIR/server.js" 2>/dev/null || true
log "Starte App auf 127.0.0.1:$PORT …"
(
  # Nur lokal lauschen – von außen ist die App ausschließlich über den Tunnel erreichbar
  export APP_PASSWORD SESSION_SECRET COMFY_URL DATA_DIR MODELS_DIR OUTPUT_DIR CIVITAI_TOKEN HF_TOKEN POD_SECRET PORT HOSTNAME=127.0.0.1 NODE_ENV=production
  cd "$APP_DIR"
  while true; do
    echo "[$(date)] start" >> "$LOG_DIR/frontend.log"
    node "$APP_DIR/server.js" >> "$LOG_DIR/frontend.log" 2>&1 || true
    echo "[$(date)] beendet, Neustart in 3 s" >> "$LOG_DIR/frontend.log"
    sleep 3
  done
) </dev/null >/dev/null 2>&1 &
save_pid frontend $!
disown || true

# --- Auto-Löschen: nach IDLE_DELETE_HOURS (Standard 3) ohne Job löscht sich der Vast-Pod ---
stop_pid idle-watch
if [ -f "$APP_DIR/idle-watch.mjs" ]; then
  (
    export COMFY_URL APP_URL="http://127.0.0.1:$PORT" IDLE_STATE_FILE="$RUN_DIR/idle.json" POD_ID="${POD_ID:-$(hostname 2>/dev/null)}"
    exec node "$APP_DIR/idle-watch.mjs" >> "$LOG_DIR/idle-watch.log" 2>&1
  ) </dev/null >/dev/null 2>&1 &
  save_pid idle-watch $!
  disown || true
  log "Auto-Löschen-Wächter läuft (Log: $LOG_DIR/idle-watch.log, IDLE_DELETE_HOURS=${IDLE_DELETE_HOURS:-3})"
fi

# --- Server-Modus: Gateway + Tunnel + Anmeldung beim Server ------------------------
if [ "$AGENT" = 1 ]; then
  GATEWAY_PORT="${GATEWAY_PORT:-18189}"
  # Setup-Art (bilder/video/alles) und Kennung, damit der Server mehrere Pods auseinanderhält
  KIND_FILE=/workspace/.pod-kind
  if [ -n "${POD_KIND:-}" ]; then echo "$POD_KIND" > "$KIND_FILE" 2>/dev/null || true; fi
  POD_KIND="${POD_KIND:-$(cat "$KIND_FILE" 2>/dev/null || echo alles)}"
  case "$POD_KIND" in bilder|video|alles) ;; *) POD_KIND=alles ;; esac
  POD_ID="${POD_ID:-$(hostname 2>/dev/null)}"
  POD_ID=$(printf '%s' "$POD_ID" | tr -c 'A-Za-z0-9._-' '_' | cut -c1-64)
  POD_ID="${POD_ID:-pod-$RANDOM}"
  log "Pod-Kennung $POD_ID · Setup „$POD_KIND“"
  [ -n "${CF_TUNNEL_TOKEN:-}" ] && log "Hinweis: CF_TUNNEL_TOKEN wird ignoriert – der Tunnel für $PUBLIC_URL läuft jetzt auf dem Server."

  stop_pid gateway
  log "Starte Pod-Gateway auf 127.0.0.1:$GATEWAY_PORT …"
  (
    set +e
    export POD_SECRET COMFY_URL GATEWAY_PORT POD_ID APP_URL="http://127.0.0.1:$PORT"
    while true; do
      node "$APP_DIR/pod-gateway.mjs" >> "$LOG_DIR/gateway.log" 2>&1 || true
      sleep 3
    done
  ) </dev/null >/dev/null 2>&1 &
  save_pid gateway $!

  stop_pid tunnel
  pkill -f "cloudflared tunnel" 2>/dev/null || true
  : > "$LOG_DIR/tunnel.log"
  # http2 (TCP 443) statt quic (UDP 7844): manche Vast-Rechner lassen kein UDP raus –
  # dann bekommt der Quick Tunnel zwar eine Adresse, die aber ins Leere führt (HTTP 530).
  CF_PROTOCOL="${CF_PROTOCOL:-http2}"
  # Feste Pod-Tunnel („Plätze“): CF_GPU_TUNNEL_TOKEN + GPU_PUBLIC_URL, für weitere Pods …_2, _3, _4
  SLOT_TOKENS=(); SLOT_URLS=()
  add_slot() {
    [ -n "$1" ] || return 0
    [ -n "$2" ] || { log "FEHLER: zu $3 fehlt die Adresse $4 (z. B. https://gpu.comfyusel.uk)"; exit 1; }
    SLOT_TOKENS+=("$1"); SLOT_URLS+=("${2%/}")
  }
  add_slot "${CF_GPU_TUNNEL_TOKEN:-}" "${GPU_PUBLIC_URL:-}" CF_GPU_TUNNEL_TOKEN GPU_PUBLIC_URL
  for i in 2 3 4; do
    t="CF_GPU_TUNNEL_TOKEN_$i"; u="GPU_PUBLIC_URL_$i"
    add_slot "${!t:-}" "${!u:-}" "$t" "$u"
  done
  # Reihenfolge: „bilder“-Pods fangen beim zweiten Platz an – so kommen sich ein Bilder- und ein
  # Video-Pod, die gleichzeitig starten, gar nicht erst in die Quere.
  SLOT_ORDER=()
  for i in "${!SLOT_URLS[@]}"; do SLOT_ORDER+=("$i"); done
  if [ "$POD_KIND" = bilder ] && [ "${#SLOT_ORDER[@]}" -ge 2 ]; then SLOT_ORDER[0]=1; SLOT_ORDER[1]=0; fi
  SLOT_FILE="$RUN_DIR/tunnel-slot"
  # Wer benutzt eine feste Adresse gerade? leer = niemand, sonst die Pod-Kennung aus /_health des Gateways
  holder() {
    local out code
    out=$(curl -s -m 10 -w '\n%{http_code}' "$1/_health" 2>/dev/null) || true
    code=${out##*$'\n'}
    [ "$code" = 200 ] || return 0
    out=${out%$'\n'*}; out=${out#ok}; out=${out# }
    echo "${out:-?}"
  }
  # Ersten freien Platz ausgeben ($@ = Plätze, die übersprungen werden), sonst „quick“
  pick_slot() {
    local i h s
    for i in "${SLOT_ORDER[@]}"; do
      for s in "$@"; do [ "$i" = "$s" ] && continue 2; done
      h=$(holder "${SLOT_URLS[$i]}")
      if [ -z "$h" ] || [ "$h" = "$POD_ID" ]; then echo "$i"; return 0; fi
    done
    echo quick
  }
  SLOT=$(pick_slot)
  echo "$SLOT" > "$SLOT_FILE"
  if [ "$SLOT" != quick ]; then
    log "Starte festen Pod-Tunnel → ${SLOT_URLS[$SLOT]}"
  elif [ "${#SLOT_URLS[@]}" -gt 0 ]; then
    log "Alle festen Pod-Adressen sind von anderen Pods belegt – nehme eine Zufalls-Adresse (Quick Tunnel) …"
  else
    log "Starte Pod-Tunnel mit Zufalls-Adresse (Quick Tunnel) …"
  fi
  # Der Platz steht in $SLOT_FILE: Meldet der Server „Adresse belegt“, trägt die Anmelde-Schleife
  # unten den nächsten ein und beendet cloudflared – diese Schleife startet dann den passenden Tunnel.
  run_tunnel() {
    local slot
    slot=$(cat "$SLOT_FILE" 2>/dev/null || echo quick)
    if [ "$slot" != quick ] && [ -n "${SLOT_TOKENS[$slot]:-}" ]; then
      cloudflared tunnel --no-autoupdate --protocol "$CF_PROTOCOL" run --token "${SLOT_TOKENS[$slot]}"
    else
      cloudflared tunnel --no-autoupdate --protocol "$CF_PROTOCOL" --url "http://127.0.0.1:$GATEWAY_PORT"
    fi
  }
  (
    set +e
    wait_s=3
    while true; do
      before=$(wc -l < "$LOG_DIR/tunnel.log" 2>/dev/null || echo 0)
      run_tunnel >> "$LOG_DIR/tunnel.log" 2>&1 || true
      # Quick Tunnel abgelehnt (429 = zu viele Anfragen von dieser IP): nicht alle 3 s nachfragen –
      # das hält die Sperre nur aufrecht. Wartezeit verdoppeln (30 s … 10 min), bei Erfolg zurück auf 3 s.
      if tail -n +"$((before + 1))" "$LOG_DIR/tunnel.log" | grep -q "status 429"; then
        if [ "$wait_s" -lt 30 ]; then wait_s=30; else wait_s=$((wait_s * 2)); fi
        [ "$wait_s" -gt 600 ] && wait_s=600
        echo "$(date -u '+%Y-%m-%dT%H:%M:%SZ') Cloudflare 429 – nächster Versuch in ${wait_s} s" >> "$LOG_DIR/tunnel.log"
      else
        wait_s=3
      fi
      sleep "$wait_s"
    done
  ) </dev/null >/dev/null 2>&1 &
  save_pid tunnel $!

  # Lebenszeichen: alle 60 s anmelden (bis zur ersten Anmeldung alle 5 s). Bei Quick Tunnels
  # wird jedes Mal die aktuelle Adresse aus dem Log genommen – auch nach einem Tunnel-Neustart.
  # Manche Pod-Images haben veraltete Root-Zertifikate: curl meldet dann bei der Anmeldung
  # „SSL certificate problem: unable to get local issuer certificate“ (Exit 60) und der Pod
  # erscheint nie in der App. In dem Fall die aktuellen Zertifikate von Node nehmen.
  CA_RC=0
  curl -sS -m 20 -o /dev/null "$VPS_URL/" 2>/dev/null || CA_RC=$?
  if [ "$CA_RC" = 60 ] || [ "$CA_RC" = 77 ] || [ "$CA_RC" = 35 ]; then
    if node -e 'console.log(require("tls").rootCertificates.join("\n"))' > "$RUN_DIR/ca-node.pem" 2>/dev/null &&
       curl -sS -m 20 -o /dev/null --cacert "$RUN_DIR/ca-node.pem" "$VPS_URL/" 2>/dev/null; then
      export CURL_CA_BUNDLE="$RUN_DIR/ca-node.pem"
      log "Zertifikate des Pod-Images veraltet – nutze die von Node für die Anmeldung."
    else
      log "WARNUNG: HTTPS zu $VPS_URL klappt nicht (curl-Fehler $CA_RC) – Anmeldung wird scheitern."
    fi
  fi

  stop_pid heartbeat
  GPU_NAME=$(nvidia-smi --query-gpu=name --format=csv,noheader 2>/dev/null | head -1 | tr -d '"' || true)
  GPU_NAME="${GPU_NAME:-GPU}"
  : > "$LOG_DIR/heartbeat.log"
  (
    export VPS_URL POD_SECRET GPU_NAME LOG_DIR POD_ID POD_KIND RUN_DIR
    # Kein Abbruch bei Fehlern: „noch keine Adresse“ (grep findet nichts) ist hier normal
    set +e +o pipefail
    ok=0
    bad=0
    # Feste Adressen, die hier gar nicht zustande kommen (Neustarts ohne Erfolg) – werden nicht noch einmal probiert
    dead=0
    DEAD_SLOTS=()
    # Eigene Adresse von außen prüfen (DNS über Cloudflare, damit ein frisch vergebener
    # Name nicht am lokalen DNS-Cache scheitert). Nur erreichbare Adressen werden gemeldet.
    reachable() {
      local code
      code=$(curl -s -m 15 -o /dev/null -w '%{http_code}' --doh-url https://1.1.1.1/dns-query "$1/_health" 2>/dev/null)
      [ "$code" = 200 ] && return 0
      code=$(curl -s -m 15 -o /dev/null -w '%{http_code}' "$1/_health" 2>/dev/null)
      [ "$code" = 200 ]
    }
    while true; do
      slot=$(cat "$SLOT_FILE" 2>/dev/null || echo quick)
      if [ "$slot" != quick ] && [ -n "${SLOT_URLS[$slot]:-}" ]; then url="${SLOT_URLS[$slot]}"
      else url=$(grep -oE 'https://[a-z0-9-]+\.trycloudflare\.com' "$LOG_DIR/tunnel.log" | tail -1); fi
      if [ -n "$url" ] && ! reachable "$url"; then
        bad=$((bad + 1))
        echo " $(date '+%H:%M:%S') $url ist von außen nicht erreichbar ($bad×)" >> "$LOG_DIR/heartbeat.log"
        # Neue Adresse: ~90 s Zeit geben, danach (bzw. nach 3 Fehlschlägen im Betrieb) Tunnel neu starten
        if { [ "$ok" = 0 ] && [ "$bad" -ge 18 ]; } || { [ "$ok" = 1 ] && [ "$bad" -ge 3 ]; }; then
          [ "$ok" = 0 ] && dead=$((dead + 1))
          if [ "$slot" != quick ] && [ "$dead" -ge 2 ]; then
            # Feste Adresse kommt auch nach einem Neustart nicht zustande (im Cloudflare-Dashboard fehlt die
            # Route auf http://localhost:$GATEWAY_PORT, falscher Token, DNS …): nicht ewig weiterprobieren,
            # sondern den nächsten Platz bzw. die Zufalls-Adresse nehmen – der Pod soll sich anmelden können.
            DEAD_SLOTS+=("$slot")
            new=$(pick_slot ${DEAD_SLOTS[@]+"${DEAD_SLOTS[@]}"})
            if [ "$new" = quick ]; then where="eine Zufalls-Adresse"; else where="${SLOT_URLS[$new]}"; fi
            echo " $(date '+%H:%M:%S') $url kommt nicht zustande (Tunnel und Route im Cloudflare-Dashboard prüfen, Log: $LOG_DIR/tunnel.log) – wechsle auf $where" >> "$LOG_DIR/heartbeat.log"
            echo "$new" > "$SLOT_FILE"
            dead=0
          else
            echo " $(date '+%H:%M:%S') starte Tunnel neu …" >> "$LOG_DIR/heartbeat.log"
          fi
          pkill -f "cloudflared tunnel --no-autoupdate --protocol" 2>/dev/null
          bad=0
          ok=0
        fi
        sleep 5
        continue
      fi
      bad=0
      if [ -z "$url" ]; then
        # Diagnose: warum gibt es (noch) keine Tunnel-Adresse?
        n=$((${n:-0} + 1))
        if [ $((n % 12)) = 1 ]; then
          hint=$(grep -E "ERR|429|Too Many|failed" "$LOG_DIR/tunnel.log" | tail -1 | cut -c1-200)
          echo " $(date '+%H:%M:%S') warte auf Tunnel-Adresse …${hint:+ letzter Tunnel-Fehler: $hint}" >> "$LOG_DIR/heartbeat.log"
        fi
      else
        code=$(curl -sS -m 20 -o "$RUN_DIR/register.out" -w '%{http_code}' -X POST "$VPS_URL/api/pod/register" -H "x-pod-secret: $POD_SECRET" \
          -H "content-type: application/json" -d "{\"url\":\"$url\",\"gpu\":\"$GPU_NAME\",\"id\":\"$POD_ID\",\"kind\":\"$POD_KIND\",\"idle\":$(cat "$RUN_DIR/idle.json" 2>/dev/null || echo null)}" 2>> "$LOG_DIR/heartbeat.log")
        if [ "$code" = 200 ]; then
          cat "$RUN_DIR/register.out" >> "$LOG_DIR/heartbeat.log" 2>/dev/null
          echo " $(date '+%H:%M:%S') $url" >> "$LOG_DIR/heartbeat.log"
          ok=1
          dead=0
        elif [ "$code" = 409 ] && [ "$slot" != quick ]; then
          # Zwei Pods auf derselben festen Adresse: der Server lässt nur den ersten zu → nächsten Platz nehmen
          new=$(pick_slot "$slot" ${DEAD_SLOTS[@]+"${DEAD_SLOTS[@]}"})
          if [ "$new" = quick ]; then where="eine Zufalls-Adresse"; else where="${SLOT_URLS[$new]}"; fi
          echo " $(date '+%H:%M:%S') $url benutzt schon ein anderer Pod – wechsle auf $where" >> "$LOG_DIR/heartbeat.log"
          echo "$new" > "$SLOT_FILE"
          pkill -f "cloudflared tunnel --no-autoupdate --protocol" 2>/dev/null
          ok=0
          sleep 5
          continue
        else
          echo " $(date '+%H:%M:%S') Anmeldung fehlgeschlagen (HTTP $code) $(head -c 200 "$RUN_DIR/register.out" 2>/dev/null)" >> "$LOG_DIR/heartbeat.log"
        fi
      fi
      [ "$ok" = 1 ] && sleep 60 || sleep 5
    done
  ) </dev/null >/dev/null 2>&1 &
  save_pid heartbeat $!

  CONNECTED=0
  for _ in $(seq 1 36); do
    grep -q '"ok":true' "$LOG_DIR/heartbeat.log" 2>/dev/null && { CONNECTED=1; break; }
    sleep 5
  done
  if [ "$CONNECTED" = 1 ]; then
    log "Pod ist beim Server angemeldet → $VPS_URL"
    MSG="Pod verbunden mit ${VPS_URL} (${GPU_NAME})"
  else
    log "WARNUNG: Anmeldung beim Server noch nicht geklappt – läuft im Hintergrund weiter (Log: $LOG_DIR/heartbeat.log)"
    MSG="Pod gestartet, aber noch nicht beim Server angemeldet (${GPU_NAME})"
  fi
  if [ -n "${DISCORD_WEBHOOK_URL:-}" ]; then
    curl -fsS -H "Content-Type: application/json" -d "{\"content\": \"${MSG//\"/\\\"}\"}" "$DISCORD_WEBHOOK_URL" >/dev/null || true
  fi
  log "Fertig. Logs: $LOG_DIR/frontend.log, $LOG_DIR/gateway.log, $LOG_DIR/tunnel.log, $LOG_DIR/heartbeat.log"
  exit 0
fi

# --- 5. Auf ComfyUI warten --------------------------------------------------------
if [ "$WAIT_FOR_COMFY" -gt 0 ]; then
  log "Warte auf ComfyUI ($COMFY_URL) …"
  END=$(( $(date +%s) + WAIT_FOR_COMFY ))
  until curl -fs -o /dev/null "$COMFY_URL/system_stats"; do
    if [ "$(date +%s)" -ge "$END" ]; then
      log "ComfyUI antwortet noch nicht – Tunnel startet trotzdem (App zeigt 'ComfyUI antwortet nicht')."
      break
    fi
    sleep 2
  done
fi

# --- 6. Cloudflare Tunnel --------------------------------------------------------
stop_pid tunnel
pkill -f "cloudflared tunnel" 2>/dev/null || true
: > "$LOG_DIR/tunnel.log"
if [ -n "${CF_TUNNEL_TOKEN:-}" ]; then
  log "Starte festen Tunnel → $PUBLIC_URL"
  nohup cloudflared tunnel --no-autoupdate run --token "$CF_TUNNEL_TOKEN" >> "$LOG_DIR/tunnel.log" 2>&1 &
  save_pid tunnel $!
  URL="$PUBLIC_URL"
else
  log "Kein CF_TUNNEL_TOKEN – starte Quick Tunnel …"
  nohup cloudflared tunnel --no-autoupdate --url "http://127.0.0.1:$PORT" >> "$LOG_DIR/tunnel.log" 2>&1 &
  save_pid tunnel $!
  URL=""
  for i in $(seq 1 60); do
    URL=$(grep -oE 'https://[a-z0-9-]+\.trycloudflare\.com' "$LOG_DIR/tunnel.log" | head -1 || true)
    [ -n "$URL" ] && break
    sleep 1
  done
  log "Quick-Tunnel-Adresse: ${URL:-(nicht gefunden, siehe $LOG_DIR/tunnel.log)}"
fi

# --- 7. Discord ------------------------------------------------------------------
if [ -n "${DISCORD_WEBHOOK_URL:-}" ] && [ -n "$URL" ]; then
  GPU=$(nvidia-smi --query-gpu=name --format=csv,noheader 2>/dev/null | head -1 || echo "GPU unbekannt")
  MSG="Pod bereit: ${URL} (${GPU})"
  curl -fsS -H "Content-Type: application/json" -d "{\"content\": \"${MSG//\"/\\\"}\"}" "$DISCORD_WEBHOOK_URL" >/dev/null || log "Discord-Nachricht fehlgeschlagen"
fi

log "Fertig. Logs: $LOG_DIR/frontend.log, $LOG_DIR/tunnel.log"
