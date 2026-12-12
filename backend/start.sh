#!/usr/bin/env bash

SCRIPT_DIR=$( cd -- "$( dirname -- "${BASH_SOURCE[0]}" )" &> /dev/null && pwd )
cd "$SCRIPT_DIR" || exit

if [ -x /opt/venv/bin/python ]; then
    export PATH="/opt/venv/bin:${PATH}"
    PYTHON_BIN=/opt/venv/bin/python
else
    PYTHON_BIN="${PYTHON_BIN:-python}"
fi

# Add conditional Playwright browser installation
if [[ "${WEB_LOADER_ENGINE,,}" == "playwright" ]]; then
    if command -v playwright >/dev/null 2>&1 && [[ -z "${PLAYWRIGHT_WS_URL}" ]]; then
        echo "Installing Playwright browsers..."
        playwright install chromium
        playwright install-deps chromium
    elif ! command -v playwright >/dev/null 2>&1; then
        echo "Playwright dependency missing. Rebuild with INSTALL_PROFILE=core or INSTALL_PROFILE=full."
    fi

    "$PYTHON_BIN" - <<'PY'
try:
    import nltk
except ImportError:
    print("nltk optional dependency missing; skipping punkt_tab download.")
else:
    nltk.download("punkt_tab")
PY
fi

# The secret key signs every login and encrypts two-factor secrets, so it has to
# outlive the container: keep it in the data directory (the Docker volume), not in
# the image's working directory, which a new container starts without.
DATA_DIR_PATH="${DATA_DIR:-./data}"
KEY_FILE="$DATA_DIR_PATH/.webui_secret_key"
LEGACY_KEY_FILE=.webui_secret_key

PORT="${PORT:-8080}"
HOST="${HOST:-0.0.0.0}"
if test "$WEBUI_SECRET_KEY $WEBUI_JWT_SECRET_KEY" = " "; then
  echo "Loading WEBUI_SECRET_KEY from file, not provided as an environment variable."

  if ! [ -s "$KEY_FILE" ]; then
    mkdir -p "$DATA_DIR_PATH"
    if [ -s "$LEGACY_KEY_FILE" ]; then
      echo "Moving WEBUI_SECRET_KEY from $LEGACY_KEY_FILE to $KEY_FILE"
      (umask 077 && cp "$LEGACY_KEY_FILE" "$KEY_FILE") || exit 1
    elif [ -e "$DATA_DIR_PATH/webui.db" ]; then
      # An existing install lost its key: a new one would sign everyone out and leave
      # two-factor secrets unreadable. Stop instead of doing that silently.
      echo "ERROR: $DATA_DIR_PATH/webui.db exists but $KEY_FILE is missing and WEBUI_SECRET_KEY is not set." >&2
      echo "Put the previous key in $KEY_FILE or set WEBUI_SECRET_KEY. To start over with a new key on purpose, create $KEY_FILE yourself." >&2
      exit 1
    else
      echo "Generating WEBUI_SECRET_KEY"
      # Generate a random value to use as a WEBUI_SECRET_KEY in case the user didn't provide one.
      (umask 077 && echo $(head -c 12 /dev/random | base64) > "$KEY_FILE") || exit 1
    fi
  fi

  echo "Loading WEBUI_SECRET_KEY from $KEY_FILE"
  WEBUI_SECRET_KEY=$(cat "$KEY_FILE")
fi

if [[ "${USE_OLLAMA_DOCKER,,}" == "true" ]]; then
    echo "USE_OLLAMA is set to true, starting ollama serve."
    ollama serve &
fi

if [[ "${USE_CUDA_DOCKER,,}" == "true" ]]; then
  echo "CUDA is enabled, appending LD_LIBRARY_PATH to include torch/cudnn & cublas libraries."
  export LD_LIBRARY_PATH="$LD_LIBRARY_PATH:/usr/local/lib/python3.11/site-packages/torch/lib:/usr/local/lib/python3.11/site-packages/nvidia/cudnn/lib"
fi

# X-Forwarded-For / X-Forwarded-Proto are believed only from these peers: loopback and
# the private ranges a reverse proxy reaches the container from (Nginx on the host comes
# in through the docker bridge, 172.16.0.0/12). '*' let any client pick its own address
# (sign-in throttling, logs). uvicorn >= 0.30 takes CIDR ranges here.
FORWARDED_ALLOW_IPS="${FORWARDED_ALLOW_IPS:-127.0.0.1,::1,10.0.0.0/8,172.16.0.0/12,192.168.0.0/16,fc00::/7}"

# On SIGTERM uvicorn waits this long for open connections (socket.io stays open) before
# the app's own shutdown runs, which saves replies still streaming (main.py lifespan, up
# to 8 s more). Both together stay under the container's stop_grace_period (30 s in
# docker-compose.yaml); without a limit the wait ran into the SIGKILL.
GRACEFUL_SHUTDOWN_SECONDS="${UVICORN_TIMEOUT_GRACEFUL_SHUTDOWN:-15}"

# Check if SPACE_ID is set, if so, configure for space
if [ -n "$SPACE_ID" ]; then
  echo "Configuring for HuggingFace Space deployment"
  if [ -n "$ADMIN_USER_EMAIL" ] && [ -n "$ADMIN_USER_PASSWORD" ]; then
    echo "Admin user configured, creating"
    WEBUI_SECRET_KEY="$WEBUI_SECRET_KEY" "$PYTHON_BIN" -m uvicorn open_webui.main:app --host "$HOST" --port "$PORT" --forwarded-allow-ips "$FORWARDED_ALLOW_IPS" &
    webui_pid=$!
    echo "Waiting for webui to start..."
    while ! curl -s http://localhost:8080/health > /dev/null; do
      sleep 1
    done
    echo "Creating admin user..."
    curl \
      -X POST "http://localhost:8080/api/v1/auths/signup" \
      -H "accept: application/json" \
      -H "Content-Type: application/json" \
      -d "{ \"email\": \"${ADMIN_USER_EMAIL}\", \"password\": \"${ADMIN_USER_PASSWORD}\", \"name\": \"Admin\" }"
    echo "Shutting down webui..."
    kill $webui_pid
  fi

  export WEBUI_URL=${SPACE_HOST}
fi

WEBUI_SECRET_KEY="$WEBUI_SECRET_KEY" exec "$PYTHON_BIN" -m uvicorn open_webui.main:app --host "$HOST" --port "$PORT" --forwarded-allow-ips "$FORWARDED_ALLOW_IPS" --timeout-graceful-shutdown "$GRACEFUL_SHUTDOWN_SECONDS" --workers "${UVICORN_WORKERS:-1}"
