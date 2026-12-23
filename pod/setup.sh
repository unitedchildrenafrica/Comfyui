#!/usr/bin/env bash
# Komplett-Setup für einen neuen Vast.ai-Pod (ComfyUI-Template).
#
#   bash setup.sh bilder   WAI/Pony/Anima/Krea 2: Checkpoints, Anima, Krea 2, LoRAs, Remacri, Inspire Pack
#   bash setup.sh video    MiniMax H3 Singularity: Custom Nodes, Modelle, LoRAs
#   bash setup.sh alles    beides
#
# Dazu jedes Mal: Pod-Frontend + Cloudflare Tunnel (pod/start-frontend.sh) und
# ComfyUI-Start auf Port 18188 (/workspace/start_comfy.sh).
# Idempotent: vorhandene Dateien werden übersprungen, halbe Downloads fortgesetzt.
#
# Env (im Pod-Template):
#   CIVITAI_TOKEN   Pflicht (bilder + video)
#   HF_TOKEN        Pflicht für video (bei bilder optional – Krea 2 lädt auch ohne)
#   GH_TOKEN, APP_PASSWORD, CF_TUNNEL_TOKEN   fürs Frontend (siehe start-frontend.sh)
#   VPS_URL, POD_SECRET   Server-Modus: Pod meldet sich beim eigenen Server an (statt eigener App/Tunnel)
#   DISCORD_WEBHOOK_URL   optional
#   SINGULARITY_VERSION   optional: 2 = Singularity V2 statt v1.3, beide = beide laden (Standard: 1.3)
#   EROSMAX               optional: 0 = 10Eros-Max (zweites Video-Modell, 20 GB) nicht laden
#   WITH_QWEN=1     optional (video): llama-cpp-python für den Qwen-Prompt-Schreiber bauen
#   SKIP_FRONTEND=1 optional: kein Frontend/Tunnel starten

MODE="${1:-alles}"
case "$MODE" in bilder|video|alles) ;; *) echo "Aufruf: bash setup.sh bilder|video|alles"; exit 1 ;; esac
want() { [ "$MODE" = alles ] || [ "$MODE" = "$1" ]; }
# Was der Pod kann (für Server und Speicher-Profil). Zweiter Lauf mit anderem Modus – erst „video“,
# dann „bilder“ nachladen – heißt: der Pod kann danach beides. Geladen wird trotzdem nur $MODE.
PREV_KIND=$(cat /workspace/.pod-kind 2>/dev/null || true)
KIND="$MODE"
case "$PREV_KIND" in bilder|video|alles) [ "$PREV_KIND" != "$MODE" ] && KIND=alles ;; esac

C="${COMFY_DIR:-/workspace/ComfyUI}"
P=/venv/main/bin/python; [ -x "$P" ] || P=$(command -v python3)
PORT="${COMFY_PORT:-18188}"
M=$C/models
GH_REPO="${GH_REPO:-unitedchildrenafrica/Comfyui}"
GH_REF="${GH_REF:-main}"
LOG_DIR=/workspace/logs
FRONTEND_VERSION="1.53.6"   # neuere Frontends (1.55.x) lassen die DaSiWa-Buttons abstürzen
FAIL=()
mkdir -p "$LOG_DIR" "$M/.done"
step() { echo; echo "===== $*"; }

# --- Pflicht-Variablen prüfen ---------------------------------------------------------
MISSING=()
[ -n "${CIVITAI_TOKEN:-}" ] || MISSING+=(CIVITAI_TOKEN)
if want video && [ -z "${HF_TOKEN:-}" ]; then MISSING+=(HF_TOKEN); fi
if [ "${SKIP_FRONTEND:-0}" != 1 ]; then
  [ -n "${GH_TOKEN:-}" ] || MISSING+=(GH_TOKEN)
  # Im Server-Modus (VPS_URL + POD_SECRET) loggt sich niemand direkt auf dem Pod ein
  if [ -z "${VPS_URL:-}" ] && [ -z "${APP_PASSWORD:-}" ]; then MISSING+=(APP_PASSWORD); fi
  if [ -n "${VPS_URL:-}" ] && [ -z "${POD_SECRET:-}" ]; then MISSING+=(POD_SECRET); fi
fi
if [ ${#MISSING[@]} -gt 0 ]; then
  echo "!! Fehlende Umgebungsvariablen: ${MISSING[*]} – im Pod-Template eintragen."
  exit 1
fi

# --- 0. Frontend + Tunnel sofort starten (App nach ~1 Min erreichbar) ----------------
if [ "${SKIP_FRONTEND:-0}" != 1 ]; then
  step "0. Pod-Frontend + Tunnel (im Hintergrund, Log: $LOG_DIR/start-frontend.log)"
  HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
  START="$HERE/start-frontend.sh"
  # Im Repo-Checkout die mitgelieferte Version nehmen, sonst immer die neueste laden
  # (eine alte Kopie in /workspace darf keine Korrekturen verschlucken)
  if [ ! -d "$HERE/../.git" ]; then
    START=/workspace/start-frontend.sh
    if curl -fsSL --retry 5 --retry-all-errors --retry-delay 3 -H "Authorization: Bearer $GH_TOKEN" -H "Accept: application/vnd.github.raw" \
      "https://api.github.com/repos/$GH_REPO/contents/pod/start-frontend.sh?ref=$GH_REF" -o "$START.new"; then
      mv "$START.new" "$START"
    else
      rm -f "$START.new"
      [ -f "$START" ] && echo ">> start-frontend.sh nicht ladbar – nutze vorhandene Kopie" || FAIL+=("start-frontend.sh laden")
    fi
  fi
  # Tunnel nicht erst nach ComfyUI starten – ComfyUI kommt hier erst ganz am Ende hoch
  if [ -f "$START" ]; then
    # setsid: eigene Sitzung – überlebt das Schließen des Terminals
    # POD_KIND: der Server verteilt bei zwei Pods Bilder an den „bilder“-Pod, Videos an den anderen
    POD_KIND="$KIND" COMFY_URL="http://127.0.0.1:$PORT" WAIT_FOR_COMFY=0 PF_DETACHED=1 setsid nohup bash "$START" > "$LOG_DIR/start-frontend.log" 2>&1 < /dev/null &
  fi
fi

step "1. Umgebung"
nvidia-smi --query-gpu=name,memory.total,driver_version --format=csv,noheader
Q=$(awk '{print $1" "$2}' /sys/fs/cgroup/cpu.max 2>/dev/null)
if [ -n "$Q" ] && [ "${Q%% *}" != "max" ]; then VCPU=$(( ${Q%% *} / ${Q##* } )); else VCPU=$(nproc); fi
THREADS=$(( VCPU > 2 ? VCPU - 1 : 1 ))
echo ">> Modus $MODE (Pod kann: $KIND) | vCPUs $VCPU → Threads $THREADS"

# bilder inkl. Krea 2 (~17 GB: UNet 12,2 + Text-Encoder 4,9)
NEED=75; want video && NEED=97; [ "$MODE" = alles ] && NEED=167
FREE=$(df -BG --output=avail /workspace | tail -1 | tr -dc 0-9)
DISK=$(df -BG --output=size /workspace | tail -1 | tr -dc 0-9)
DISK_FULL=0
if [ "${DISK:-0}" -lt "$NEED" ]; then
  # Die Festplatte selbst ist zu klein – das Setup liefe 20 Min und bräche dann mitten im Laden ab
  echo
  echo "!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!"
  echo "!! FESTPLATTE ZU KLEIN: Pod hat ${DISK} GB, '$MODE' braucht ca. $NEED GB."
  echo "!! Bei Vast lässt sich die Disk nachträglich nicht vergrößern:"
  echo "!! Pod löschen und neu mieten mit mind. $(( NEED + 20 )) GB Disk Space."
  echo "!! Weiter in 20 s – Strg+C bricht ab."
  echo "!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!"
  sleep 20
elif [ "${FREE:-0}" -lt "$NEED" ]; then
  echo "!! Nur ${FREE} GB frei auf /workspace – für '$MODE' ca. $NEED GB nötig (bei schon geladenen Modellen harmlos)"
  sleep 5
fi

step "2. Vast-ComfyUI stoppen"
supervisorctl stop comfyui >/dev/null 2>&1
pkill -f unbuffer 2>/dev/null; pkill -f main.py 2>/dev/null; sleep 3

step "3. System + ComfyUI"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq && apt-get install -y -qq aria2 ffmpeg git zip >/dev/null
if [ ! -f "$C/main.py" ]; then
  git clone -q https://github.com/comfyanonymous/ComfyUI.git "$C" || { echo "!! ComfyUI-Klon fehlgeschlagen"; exit 1; }
else
  # H3 und Krea 2 (CLIPLoader-Typ „krea2“) brauchen das aktuelle ComfyUI
  git -C "$C" fetch origin -q && git -C "$C" reset --hard origin/master -q &&
    git -C "$C" branch --set-upstream-to=origin/master master >/dev/null 2>&1
fi
echo ">> ComfyUI: $(git -C "$C" log -1 --format='%h %cd')"
cd "$C" && $P -m pip install -q -r requirements.txt

# PyTorch muss zu CUDA 13 passen, manche Vast-Images bringen noch cu128 mit
DRV=$(sed -n 's/.*Kernel Module.*  \([0-9]*\)\..*/\1/p' /proc/driver/nvidia/version 2>/dev/null | head -1)
TCU=$($P -c "import torch;print(torch.version.cuda or '')" 2>/dev/null)
if [ "${DRV:-0}" -ge 580 ] && [[ "$TCU" != 13* ]]; then
  echo "-- PyTorch ist für CUDA $TCU, Treiber $DRV kann 13 → installiere cu130"
  $P -m pip install -q --upgrade torch torchvision torchaudio --index-url https://download.pytorch.org/whl/cu130
elif [ "${DRV:-0}" -lt 580 ]; then
  echo "!! Treiber $DRV < 580 (kein CUDA 13) → 'comfy kitchen attention' im H3-Workflow geht evtl. nicht"
fi
$P -c "import torch; print('>> torch', torch.__version__, torch.cuda.is_available()); torch.zeros(1).cuda()" || FAIL+=("torch")
$P -m pip install -q "comfyui-frontend-package==$FRONTEND_VERSION"

step "4. Custom Nodes"
mkdir -p "$C/custom_nodes"; cd "$C/custom_nodes" || exit 1
REPOS=()
# Impact Pack + Subpack: ADetailer (FaceDetailer + Gesichts-/Hand-Erkennung)
want bilder && REPOS+=(ltdrdata/ComfyUI-Inspire-Pack ltdrdata/ComfyUI-Impact-Pack ltdrdata/ComfyUI-Impact-Subpack)
want video && REPOS+=(rgthree/rgthree-comfy kijai/ComfyUI-KJNodes city96/ComfyUI-GGUF
  darksidewalker/ComfyUI-DaSiWa-Nodes Kosinkadink/ComfyUI-VideoHelperSuite
  pixaroma/ComfyUI-Pixaroma huchukato/ComfyUI-PerfectVideoResolution huchukato/ComfyUI-QwenVL-Mod)
for repo in "${REPOS[@]}"; do
  d="${repo#*/}"
  if [ -d "$d" ]; then
    git -C "$d" fetch -q origin
    R=$(git -C "$d" remote show origin | sed -n 's/.*HEAD branch: //p')
    git -C "$d" reset --hard "origin/${R:-main}" -q 2>/dev/null || echo "-- $d Update übersprungen"
  else
    git clone -q --depth 1 "https://github.com/$repo" "$d" || FAIL+=("$d")
  fi
  [ -f "$d/requirements.txt" ] && $P -m pip install -q -r "$d/requirements.txt"
done
want bilder && mkdir -p ComfyUI-Inspire-Pack/prompts && touch ComfyUI-Inspire-Pack/prompts/prompts.txt
# Frontend nochmal festhalten, falls ein Node-Paket es hochgezogen hat
$P -m pip install -q "comfyui-frontend-package==$FRONTEND_VERSION"

# Speicher-Modus pro Job: ComfyUI läuft auf Video-Pods mit --disable-smart-memory (schnell für Videos,
# das große Modell bekommt das ganze VRAM). Damit würde aber jedes Bild Checkpoint, CLIP, VAE und
# Upscaler bei jedem Schritt neu in die Grafikkarte laden (~30 s statt ~11 s). Diese kleine Erweiterung
# schaltet Smart Memory für Bild-Jobs wieder ein und vor dem ersten Video-Job wieder aus.
mkdir -p "$C/custom_nodes/pod-memory-mode"
cat > "$C/custom_nodes/pod-memory-mode/__init__.py" << 'PYEOF'
"""Pod-Frontend: Speicher-Modus pro Job (siehe pod/setup.sh)."""
import functools
import logging

import comfy.model_management as mm
import execution
from comfy.cli_args import args

VIDEO_NODES = {"MiniMaxH3Director", "WanImageToVideo", "VHS_VideoCombine", "DaSiWa_EnhancedVideoCombine"}
# Nur aktiv, wenn ComfyUI mit --disable-smart-memory gestartet wurde (Video-Profil)
ACTIVE = bool(getattr(mm, "DISABLE_SMART_MEMORY", False))
_state = {"video": None}


def _is_video(prompt):
    try:
        return any(isinstance(n, dict) and n.get("class_type") in VIDEO_NODES for n in prompt.values())
    except Exception:
        return False


def _apply(prompt):
    if not ACTIVE:
        return
    video = _is_video(prompt)
    if video == _state["video"]:
        return
    if video and _state["video"] is False:
        # Von Bildern auf Video: Grafikkarte räumen, damit das Video-Modell das ganze VRAM bekommt
        mm.unload_all_models()
        mm.soft_empty_cache()
    mm.DISABLE_SMART_MEMORY = video
    args.disable_smart_memory = video
    _state["video"] = video
    logging.info("[pod-memory] %s", "Video-Job: Smart Memory aus" if video else "Bild-Job: Smart Memory an")


def _safe_apply(prompt):
    try:
        _apply(prompt)
    except Exception as e:  # nie einen Job wegen dieser Erweiterung scheitern lassen
        logging.warning("[pod-memory] %s", e)


_PE = execution.PromptExecutor
if hasattr(_PE, "execute"):
    _orig = _PE.execute

    @functools.wraps(_orig)
    def execute(self, prompt, *a, **kw):
        _safe_apply(prompt)
        return _orig(self, prompt, *a, **kw)

    _PE.execute = execute
if hasattr(_PE, "execute_async"):
    _orig_async = _PE.execute_async

    @functools.wraps(_orig_async)
    async def execute_async(self, prompt, *a, **kw):
        _safe_apply(prompt)
        return await _orig_async(self, prompt, *a, **kw)

    _PE.execute_async = execute_async

logging.info("[pod-memory] geladen (%s)", "aktiv" if ACTIVE else "inaktiv, ComfyUI läuft ohne --disable-smart-memory")
NODE_CLASS_MAPPINGS = {}
PYEOF

H=$C/custom_nodes/ComfyUI-DaSiWa-Nodes/nodes/helper_pyav_video.py
if want video; then
  step "5. x264-Patch (schnelleres Encoding)"
  sed -i "s/{\"crf\": q, \"preset\": \"medium\"}/{\"crf\": q, \"preset\": \"veryfast\", \"threads\": \"$THREADS\"}/" "$H" 2>/dev/null
  grep -q '"preset": "veryfast"' "$H" 2>/dev/null && echo ">> aktiv" || echo "-- nicht gesetzt"
fi

# --- Download-Helfer -----------------------------------------------------------------
CV="https://civitai.red/api/download/models"
HFH=(--header="Authorization: Bearer ${HF_TOKEN:-}")
# Öffentliche HF-Repos (Krea 2): Token nur mitschicken, wenn gesetzt
HFO=(); [ -n "${HF_TOKEN:-}" ] && HFO=("${HFH[@]}")

small() { [ "$(stat -c %s "$1" 2>/dev/null || echo 0)" -lt 1000000 ]; }

# Platte voll: einmal klar sagen, die restlichen Downloads überspringen (statt Dutzende Fehlermeldungen)
NOSPACE=()
disk_full() {
  NOSPACE+=("$1")
  [ "$DISK_FULL" = 1 ] && return
  DISK_FULL=1
  echo
  echo "!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!"
  echo "!! FESTPLATTE VOLL bei $1 (Pod: ${DISK} GB, '$MODE' braucht ca. $NEED GB)."
  echo "!! Die restlichen Modelle werden übersprungen."
  echo "!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!"
}

# dl <url> <ordner> <datei> [aria2-optionen…] – aria2, bei Ablehnung curl
dl() {
  local url="$1" dir="$2" name="$3"; shift 3
  local dest="${dir:?}/${name:?}"
  mkdir -p "$dir"
  if [ -s "$dest" ] && [ ! -f "$dest.aria2" ]; then echo ">> skip $name"; return; fi
  if [ "$DISK_FULL" = 1 ]; then echo "-- übersprungen (Festplatte voll): $name"; NOSPACE+=("$name"); return; fi
  aria2c -x16 -s16 -k1M -c --auto-file-renaming=false --console-log-level=warn --summary-interval=60 \
      --download-result=hide "$@" -d "$dir" -o "$name" "$url"
  local rc=$?
  if [ $rc = 9 ]; then
    # aria2 Exit 9 = kein Platz mehr. curl würde nur noch einmal bis zum Anschlag laden.
    rm -f "${dir:?}/${name:?}" "${dir:?}/${name:?}.aria2"
    disk_full "$name"; return
  elif [ $rc != 0 ]; then
    echo "-- aria2 abgelehnt, versuche curl: $name"
    rm -f "${dir:?}/${name:?}" "${dir:?}/${name:?}.aria2"
    local hdr=(); [ $# -gt 0 ] && hdr=(-H "${1#--header=}")
    curl -sSL --fail --retry 3 "${hdr[@]}" -o "$dest" "$url"
    rc=$?
    [ $rc = 0 ] || rm -f "${dir:?}/${name:?}"
    # curl Exit 23 = Schreibfehler, praktisch immer: Platte voll
    if [ $rc = 23 ]; then disk_full "$name"; return; fi
  fi
  # Fehlerseiten (z. B. falscher Token) sind winzig – nicht als Modell behalten
  if [ ! -s "$dest" ] || small "$dest"; then
    rm -f "${dir:?}/${name:?}"
    echo "!! FEHLER $name"; FAIL+=("$name")
  fi
}
# Civitai: Token in der URL (Header scheitert am R2-Redirect)
civ() { dl "$CV/$1&token=$CIVITAI_TOKEN" "$2" "$3"; }

# civj <id?fileId> <ordner> <anzeige> – Originaldateinamen von Civitai übernehmen
civj() {
  local key; key=$(echo "$1" | tr -c 'a-zA-Z0-9' '_')
  if [ -f "$M/.done/$key" ] && [ -f "$(cat "$M/.done/$key")" ]; then echo ">> skip $3"; return; fi
  if [ "$DISK_FULL" = 1 ]; then echo "-- übersprungen (Festplatte voll): $3"; NOSPACE+=("$3"); return; fi
  mkdir -p "$2"
  local f; f=$(cd "$2" && curl -sL --fail -J -O -w "%{filename_effective}" "$CV/$1&token=$CIVITAI_TOKEN")
  if [ $? = 23 ]; then [ -n "$f" ] && rm -f "${2:?}/$f"; disk_full "$3"; return; fi
  if [ -n "$f" ] && [ -s "$2/$f" ] && ! small "$2/$f"; then
    echo ">> $3 → $f"; echo "$2/$f" > "$M/.done/$key"
  else
    echo "!! $3 nicht geladen"; FAIL+=("$3")
  fi
}

if want bilder; then
  step "6a. Bilder: SDXL-Checkpoints"
  civ "1367422?fileId=1270636" "$M/checkpoints" wai_illustrious_v10.safetensors
  civ "2883731?fileId=2763986" "$M/checkpoints" wai_illustrious_v17.safetensors
  civ "982480?fileId=888605"   "$M/checkpoints" aniversePonyXL_v40.safetensors
  civ "290640?fileId=228616"   "$M/checkpoints" ponyDiffusionV6XL.safetensors
  civ "2744564?fileId=2630962" "$M/checkpoints" nova3DCGXL_ilV90.safetensors
  civj "1023901?fileId=929617" "$M/checkpoints" "Illu-Merge"

  step "6b. Bilder: Anima"
  civ "2945208?fileId=2824391" "$M/diffusion_models" anima-base-v1.0.safetensors
  civ "2945208?fileId=2824387" "$M/text_encoders"    qwen_3_06b_base.safetensors
  civ "2110009?fileId=2004692" "$M/vae"              qwen_image_vae.safetensors
  # Anima Turbo v1.2 (8 Schritte, CFG 1, Euler) – ersetzt v1.0
  civ "3497765?fileId=3409358" "$M/diffusion_models" anima-turbo-v1.2.safetensors

  step "6c. Bilder: Remacri-Upscaler + LoRAs"
  dl "https://huggingface.co/FacehugmanIII/4x_foolhardy_Remacri/resolve/main/4x_foolhardy_Remacri.pth" \
     "$M/upscale_models" 4x_foolhardy_Remacri.pth
  civ "436219?fileId=356767" "$M/loras" incase_style.safetensors
  civ "382152?fileId=306661" "$M/loras" expressiveH.safetensors
  civ "398847?fileId=321669" "$M/loras" gothic_neon.safetensors
  civ "244808?fileId=189513" "$M/loras" disney_princesses.safetensors

  step "6d. Bilder: ADetailer-Erkennung (Gesicht, Hände)"
  dl "https://huggingface.co/Bingsu/adetailer/resolve/main/face_yolov8m.pt" "$M/ultralytics/bbox" face_yolov8m.pt
  dl "https://huggingface.co/Bingsu/adetailer/resolve/main/hand_yolov8s.pt" "$M/ultralytics/bbox" hand_yolov8s.pt
  # Impact Subpack lädt ältere YOLO-Dateien nur, wenn sie freigegeben sind (PyTorch „weights_only“)
  WL="$C/user/default/ComfyUI-Impact-Subpack/model-whitelist.txt"
  mkdir -p "$(dirname "$WL")"
  for f in face_yolov8m.pt hand_yolov8s.pt; do grep -qx "$f" "$WL" 2>/dev/null || echo "$f" >> "$WL"; done

  step "6e. Bilder: Krea 2 (LUSTIFY! v10 Turbo fp8)"
  # Modell: LUSTIFY! v10 (Krea 2, Turbo, fp8, 12,2 GB) statt des Standard-Krea-2-Turbo – NSFW schon
  # eingebaut, darum keine Krea-NSFW-LoRAs mehr. Text-Encoder aus dem öffentlichen Repo Comfy-Org/Krea-2,
  # VAE ist dieselbe wie bei Anima (oben schon geladen).
  KR=https://huggingface.co/Comfy-Org/Krea-2/resolve/main
  civ "3112728?fileId=2997637" "$M/diffusion_models" lustify-v10-krea-turbo-fp8.safetensors
  dl "$KR/text_encoders/qwen3vl_4b_fp8_scaled.safetensors" "$M/text_encoders" qwen3vl_4b_fp8_scaled.safetensors "${HFO[@]}"
  [ -s "$M/vae/qwen_image_vae.safetensors" ] || dl "$KR/vae/qwen_image_vae.safetensors" "$M/vae" qwen_image_vae.safetensors "${HFO[@]}"
  # Krea-LoRAs (krea2_nsfw_v2, krea2_turbo_nsfw …) bei Bedarf unter „Modelle“ → „Gespeicherte Links“ laden
fi

if want video; then
  step "7a. Video: MiniMax H3 Singularity"
  HF=https://huggingface.co
  # SINGULARITY (WarmBloodAban) – Ref-Fusion, kein Ref-LoRA nötig. Standard: v1.3 – V2 war im Vergleich
  # deutlich schlechter (Kachel-Hintergründe). SINGULARITY_VERSION=2 lädt nur V2, =beide zusätzlich V2
  # (zuletzt und nur bei genug Platz, siehe 7b2). Fehlende Modelle lädt auch die App per Knopf nach.
  SING="${SINGULARITY_VERSION:-1.3}"
  SING_REPO="$HF/WarmBloodAban/Minimax-h3_Singularity/resolve/main"
  SING_V2=Minimax-h3_Singularity_ref2va_v2_pruned_int8.safetensors
  if [ "$SING" != "2" ]; then
    dl "$SING_REPO/Minimax-h3_Singularity_ref2va_Pruned_v1.3_int8.safetensors" \
       "$M/diffusion_models" Minimax-h3_Singularity_ref2va_Pruned_v1.3_int8.safetensors "${HFH[@]}"
  else
    dl "$SING_REPO/$SING_V2" "$M/diffusion_models" "$SING_V2" "${HFH[@]}"
  fi
  # Heretic Text-Encoder (unzensiert, NVFP4)
  dl "$HF/sakamakismile/Qwen3-VL-32B-Heretic-MiniMax-H3-NVFP4/resolve/main/qwen3vl_32b_heretic_minimax_h3_nvfp4.safetensors" \
     "$M/text_encoders" qwen3vl_32b_heretic_minimax_h3_nvfp4.safetensors "${HFH[@]}"
  # Offizielle REF2V-Turbo-LoRA (4-Step, Comfy-Org)
  dl "$HF/Comfy-Org/MiniMax-H3/resolve/main/loras/minimax_h3_ref2v_turbo_4step_v0.1_comfyui_bf16.safetensors" \
     "$M/loras" minimax_h3_ref2v_turbo_4step_v0.1_comfyui_bf16.safetensors "${HFH[@]}"
  # Neuere REF2V-Turbo-LoRAs (lightx2v): in der App in der LoRA-Liste statt v0.1 wählen
  dl "$HF/lightx2v/Minimax-h3-Turbo/resolve/main/minimax_h3_ref2v_turbo_4step_v1.0_768p_comfyui_bf16.safetensors" \
     "$M/loras" minimax_h3_ref2v_turbo_4step_v1.0_768p_comfyui_bf16.safetensors "${HFH[@]}"
  dl "$HF/lightx2v/Minimax-h3-Turbo/resolve/main/minimax_h3_ref2v_turbo_8step_v1.1_768p_comfyui_bf16.safetensors" \
     "$M/loras" minimax_h3_ref2v_turbo_8step_v1.1_768p_comfyui_bf16.safetensors "${HFH[@]}"
  dl "$HF/Comfy-Org/MiniMax-H3/resolve/main/text_encoders/qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors" \
     "$M/text_encoders" qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors "${HFH[@]}"
  dl "$HF/Comfy-Org/MiniMax-H3/resolve/main/vae/minimax_h3_video_vae_fp16.safetensors" \
     "$M/vae/MiniMaxH3" minimax_h3_video_vae_fp16.safetensors "${HFH[@]}"
  # Schnellere Video-VAE (int8, ca. 2× schnelleres Decodieren) – in der App unter „Modelle“ wählbar
  dl "$HF/Comfy-Org/MiniMax-H3/resolve/main/vae/minimax_h3_video_vae_int8_convrot.safetensors" \
     "$M/vae/MiniMaxH3" minimax_h3_video_vae_int8_convrot.safetensors "${HFH[@]}"
  dl "$HF/Comfy-Org/MiniMax-H3/resolve/main/vae/minimax_h3_audio_vae_fp32.safetensors" \
     "$M/vae/MiniMaxH3" minimax_h3_audio_vae_fp32.safetensors "${HFH[@]}"
  dl "$HF/Kijai/MiniMax-H3-TAE/resolve/main/vae_approx/taeh3.safetensors" \
     "$M/vae_approx" taeh3.safetensors "${HFH[@]}"
  dl "$HF/Comfy-Org/frame_interpolation/resolve/main/frame_interpolation/rife_v4.26.safetensors" \
     "$M/frame_interpolation" rife_v4.26.safetensors "${HFH[@]}"
  dl "$HF/Kim2091/2x-AnimeSharpV4/resolve/main/2x-AnimeSharpV4_RCAN.safetensors" \
     "$M/upscale_models" 2x-AnimeSharpV4_RCAN.safetensors "${HFH[@]}"
  # Latent-Upscaler (LBH, 2D v1, 364 MB) für „In HD neu erstellen“ – die DaSiWa-Node „Enhanced Upscale“
  # findet ihn unter latent_upscale_models; ohne ihn würde nur interpoliert
  dl "$HF/LBH-123-AI/Minimax_h3_latent_Upscaler/resolve/main/minimax_h3_latent_upscaler_2d_conv_v1/minimax_h3_latent_upscaler_2d_conv_v1_fp16.safetensors" \
     "$M/latent_upscale_models" minimax_h3_latent_upscaler_2d_conv_v1_fp16.safetensors "${HFH[@]}"
  # Manche Workflows suchen die VAEs im vae-Hauptordner
  ln -sf "$M/vae/MiniMaxH3/minimax_h3_video_vae_fp16.safetensors" "$M/vae/minimax_h3_video_vae_fp16.safetensors"
  ln -sf "$M/vae/MiniMaxH3/minimax_h3_audio_vae_fp32.safetensors" "$M/vae/minimax_h3_audio_vae_fp32.safetensors"

  step "7b. Video: LoRAs"
  # Nur noch Mystic XXX V4 und die sieben Motion-LoRAs für „Bild animieren“ (MiniMax H3). Die Motion-
  # LoRAs liegen unter ihrem Originalnamen von Civitai in loras/MiniMaxH3 – dieselbe Liste wie
  # H3A_LORAS in lib/animateH3.ts. Zeile: <datei> <versions-id> <datei-id> [unterordner]
  while read -r name id fid sub; do
    [ -z "$name" ] && continue
    civ "$id?fileId=$fid" "$M/loras${sub:+/$sub}" "$name"
  done <<'LORAS'
MysticXXXV4.safetensors 3266628 3150341
H3_Slop_Twerk_LoRa_V0.2_epoch_6.safetensors 3283175 3167429 MiniMaxH3
ass_jiggle_H3_i2v_v1.0.safetensors 3255024 3138092 MiniMaxH3
breastplayjiggle_h3_v2.safetensors 3278283 3162350 MiniMaxH3
MessyBlowjob_v1_H3.safetensors 3399472 3289886 MiniMaxH3
thr0at_H3_AV_v2-000100.safetensors 3399886 3290337 MiniMaxH3
IcySlap_v1.safetensors 3290857 3175333 MiniMaxH3
h3_base_fingering_v1.1-6000.safetensors 3342542 3229287 MiniMaxH3
LORAS

  step "7b2. Video: weitere Modelle der Schnellwahl"
  # Zuletzt und nur bei genug Platz: Diese Modelle dürfen nie ein Pflicht-Modell von der Platte verdrängen.
  # extra <url> <datei> <anzeige>
  extra() {
    local free; free=$(df -BG --output=avail "$M" | tail -1 | tr -dc 0-9)
    if [ -e "$M/diffusion_models/$2" ] || [ "${free:-0}" -ge 26 ]; then
      dl "$1" "$M/diffusion_models" "$2" "${HFH[@]}"
    else
      echo ">> $3 ausgelassen: nur ${free:-?} GB frei (braucht ca. 21 GB)."
      echo "   Lässt sich später in der App unter Video → Modelle nachladen."
    fi
  }
  # 10Eros-Max v1.0 (TenStrip): Ref2VA mit eingebautem 8-Step-Turbo – in der App lcm / simple, 8 Steps
  EROS=10Eros_Max_8stepTurbo_v1.0_ref2va_orthfix_int8.safetensors
  [ "${EROSMAX:-1}" != 0 ] && extra "$HF/TenStrip/10Eros-Max/resolve/main/$EROS" "$EROS" "10Eros-Max"
  [ "$SING" = "beide" ] && extra "$SING_REPO/$SING_V2" "$SING_V2" "Singularity V2"
fi

step "7c. SageAttention (optional schnellere Attention)"
# Version 1 ist reines Triton – läuft auf 4090 und 5090 ohne Kompilieren. Eingeschaltet wird sie
# erst mit „bash /workspace/start_comfy.sh … sage“ (oder SAGE=1 beim Setup).
$P -m pip install -q "sageattention==1.0.6" 2>/dev/null && $P -c "import sageattention" 2>/dev/null &&
  echo ">> SageAttention installiert (Schalter: start_comfy.sh <profil> sage)" || echo ">> SageAttention nicht installierbar – egal, läuft auch ohne"

step "8. ComfyUI starten (Port $PORT)"
# Speicher-Profil:
#   „video“ = Modelle aggressiv aus der Grafikkarte räumen (--disable-smart-memory), aber nur bei
#             Video-Jobs: Bild-Jobs bekommen über custom_nodes/pod-memory-mode Smart Memory zurück.
#             Auf der 4090 (24 GB) das schnelle Profil für Videos: Das H3-Modell bekommt das ganze VRAM,
#             statt bei jedem Sampling-Step Teile über PCIe nachzuladen. Gemessen: 13-s-Clip mit
#             „bild“ ~21 min, auf Pods mit „video“ früher ~11 min.
#   „bild“  = Modelle bleiben zwischen Jobs geladen – gut für viele Bilder hintereinander.
# Darum: jeder Pod mit Video (Modus video/alles) startet mit „video“, egal wie viel RAM er hat;
# reine Bild-Pods mit „bild“.
RAM_GB=$(awk '/MemTotal/ {print int($2/1048576)}' /proc/meminfo)
LIMIT=$(cat /sys/fs/cgroup/memory.max 2>/dev/null || echo max)
[ "$LIMIT" != max ] && [ "$LIMIT" -gt 0 ] 2>/dev/null && RAM_GB=$(( LIMIT / 1073741824 ))
DEFAULT_PROFILE=bild
if [ "$KIND" != bilder ]; then DEFAULT_PROFILE=video; fi
echo ">> RAM ${RAM_GB} GB → Speicher-Profil $DEFAULT_PROFILE"
DEFAULT_SAGE=""; [ "${SAGE:-0}" = 1 ] && DEFAULT_SAGE=sage
cat > /workspace/start_comfy.sh << EOF
#!/usr/bin/env bash
# bash /workspace/start_comfy.sh [bild|video] [sage]   (ohne Angabe: $DEFAULT_PROFILE $DEFAULT_SAGE)
PROFILE="\${1:-$DEFAULT_PROFILE}"
SAGE="\${2-$DEFAULT_SAGE}"
case "\$PROFILE" in
  # Kein --cache-none mehr: ComfyUIs Standard (--cache-ram) räumt bei knappem RAM selbst auf,
  # und pod-memory-mode (custom_nodes) schaltet für Bild-Jobs Smart Memory wieder ein.
  video) MEM="--disable-smart-memory --reserve-vram 1.0" ;;
  *)     PROFILE=bild; MEM="--reserve-vram 1.0"
         # Reiner Bild-Pod: klassisch laden (Modell bleibt ganz in der Grafikkarte). Das dynamische
         # Laden hing nach einem Abbruch beim nächsten Job fest; SDXL braucht es nicht.
         # NICHT bei Pods mit Video: H3 passt nicht komplett ins VRAM und bricht ohne dynamisches
         # Laden sofort mit „out of memory“ ab.
         [ "$KIND" = bilder ] && grep -q -- "--disable-dynamic-vram" "$C/comfy/cli_args.py" 2>/dev/null && MEM="\$MEM --disable-dynamic-vram" ;;
esac
if [ "\$SAGE" = sage ]; then
  if $P -c "import sageattention" 2>/dev/null; then MEM="\$MEM --use-sage-attention"; PROFILE="\$PROFILE + SageAttention"
  else echo "SageAttention ist nicht installiert – starte ohne"; fi
fi
supervisorctl stop comfyui >/dev/null 2>&1
pkill -f unbuffer 2>/dev/null; pkill -f main.py 2>/dev/null; sleep 4
sed -i 's/{"crf": q, "preset": "medium"}/{"crf": q, "preset": "veryfast", "threads": "$THREADS"}/' "$H" 2>/dev/null
cd $C
OMP_NUM_THREADS=$THREADS MKL_NUM_THREADS=$THREADS PYTORCH_CUDA_ALLOC_CONF=expandable_segments:True \\
nohup $P main.py --listen 0.0.0.0 --port $PORT --enable-cors-header \\
  \$MEM > /workspace/comfy.log 2>&1 &
echo "ComfyUI startet auf Port $PORT (Profil \$PROFILE) – Log: tail -f /workspace/comfy.log"
EOF
chmod +x /workspace/start_comfy.sh
bash /workspace/start_comfy.sh
UP=0
for _ in $(seq 1 100); do curl -fs "localhost:$PORT/system_stats" >/dev/null && UP=1 && break; sleep 3; done
[ "$UP" = 1 ] || FAIL+=("ComfyUI startet nicht (siehe /workspace/comfy.log)")

step "CHECKS"
has() { curl -s "localhost:$PORT/object_info/$1" | grep -q "\"$2\""; }
if want bilder; then
  has "LoadPromptsFromFile%20%2F%2FInspire" "LoadPromptsFromFile //Inspire" && echo "OK  Inspire-Nodes" || FAIL+=("Inspire-Nodes")
  has FaceDetailer FaceDetailer && echo "OK  ADetailer (Impact Pack)" || FAIL+=("Impact Pack (ADetailer)")
  if has UltralyticsDetectorProvider face_yolov8m.pt; then echo "OK  ADetailer-Erkennung (Impact Subpack)"
  else FAIL+=("Impact Subpack / face_yolov8m.pt (ADetailer)"); fi
  if has CLIPLoader krea2; then echo "OK  CLIPLoader-Typ krea2 (Krea 2)"
  else FAIL+=("CLIPLoader-Typ krea2 fehlt – ComfyUI zu alt für Krea 2"); fi
  if has ModelSamplingAuraFlow ModelSamplingAuraFlow; then echo "OK  ModelSamplingAuraFlow (Anima Shift)"
  else echo "--  ModelSamplingAuraFlow fehlt (App nutzt dann ModelSamplingSD3)"; fi
  echo "-- Checkpoints:"; ls -lh "$M"/checkpoints/*.safetensors 2>/dev/null | awk '{print "   "$5"\t"$9}'
fi
if want video; then
  ffmpeg -hide_banner -f lavfi -i testsrc=duration=1:size=1280x720:rate=24 -c:v h264_nvenc -f null - >/dev/null 2>&1 &&
    echo "NVENC: JA" || echo "NVENC: NEIN (libx264 auf CPU)"
  for n in MiniMaxH3SigmaShift MiniMaxH3Director MiniMaxH3DirectorGuide DaSiWa_EnhancedVideoCombine DaSiWa_LTX2LoraLoader \
           DaSiWa_SeedControl ModelPreviewOverrideKJ FrameInterpolationModelLoader VHS_VideoCombine; do
    has "$n" "$n" && echo "OK  $n" || FAIL+=("$n")
  done
fi
echo "-- Dateien:"
for d in checkpoints diffusion_models text_encoders vae vae_approx loras frame_interpolation upscale_models; do
  echo "   $d: $(find "$M/$d" \( -name '*.safetensors' -o -name '*.pth' \) 2>/dev/null | wc -l)"
done
ls "$M"/*/*.aria2 2>/dev/null && FAIL+=("unfertige Downloads")
grep -q "already in use" /workspace/comfy.log 2>/dev/null && FAIL+=("Port $PORT belegt")

if [ "${WITH_QWEN:-0}" = 1 ] && want video; then
  step "OPTIONAL: llama-cpp-python mit CUDA (10–20 Min)"
  if command -v nvcc >/dev/null 2>&1 || [ -x /usr/local/cuda/bin/nvcc ]; then
    export PATH=/usr/local/cuda/bin:$PATH
    apt-get install -y -qq cmake build-essential >/dev/null
    CMAKE_ARGS="-DGGML_CUDA=on" FORCE_CMAKE=1 $P -m pip install -q --no-cache-dir \
      "llama-cpp-python @ git+https://github.com/JamePeng/llama-cpp-python" &&
      echo "OK  llama-cpp-python – ComfyUI neu starten: bash /workspace/start_comfy.sh" ||
      echo "!! llama-cpp-Build fehlgeschlagen – Workflow mit passthrough=true nutzen"
  else
    echo "!! Kein nvcc auf diesem Pod – Qwen-Schreiber nicht möglich"
  fi
fi

echo
GPU=$(nvidia-smi --query-gpu=name --format=csv,noheader 2>/dev/null | head -1)
if [ ${#NOSPACE[@]} -gt 0 ]; then
  FAIL+=("Festplatte voll")
  MSG="Setup '$MODE' NICHT fertig: FESTPLATTE VOLL (Pod hat ${DISK} GB, nötig ca. $NEED GB) – ${#NOSPACE[@]} Modelle fehlen: ${NOSPACE[*]}. Nochmal starten hilft nicht. Pod löschen und mit mind. $(( NEED + 20 )) GB Disk neu mieten – oder nur einen Teil laden: setup.sh bilder (ca. 75 GB) bzw. setup.sh video (ca. 90 GB)."
elif [ ${#FAIL[@]} -gt 0 ]; then
  MSG="Setup '$MODE' fertig MIT PROBLEMEN: ${FAIL[*]} – Skript nochmal starten (setzt fort)"
else
  MSG="Setup '$MODE' fertig ✓ ($GPU) – https://comfy.comfyusel.uk"
fi
echo ">> $MSG"
[ "${SKIP_FRONTEND:-0}" != 1 ] && echo ">> Frontend-Logs: $LOG_DIR/start-frontend.log, $LOG_DIR/frontend.log, $LOG_DIR/tunnel.log"
if [ -n "${DISCORD_WEBHOOK_URL:-}" ]; then
  curl -fsS -H "Content-Type: application/json" -d "{\"content\": \"${MSG//\"/\\\"}\"}" "$DISCORD_WEBHOOK_URL" >/dev/null || true
fi
[ ${#FAIL[@]} -eq 0 ]
