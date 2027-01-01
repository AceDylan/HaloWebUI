#!/bin/sh
# Shared by PR and main CI; no Hermes installation or live Docker/CI service needed.
set -eu
cd "$(dirname "$0")/.."
python -m pytest -q -p no:cacheprovider scripts/tests/test_host_deploy.py scripts/tests/test_image_promotion.py \
    scripts/tests/test_ci_scope.py
cd integrations/hermes-plugin/halowebui-teams
exec python -m pytest -q -p no:cacheprovider \
    tests/test_gateway_release.py \
    tests/test_deploy_recovery.py \
    tests/test_local_inspect.py \
    tests/test_log_polling.py \
    tests/test_review_gate.py \
    tests/test_run_record.py \
    tests/test_delivery_receipts.py \
    tests/test_stop_receipts.py \
    tests/test_fallback_receipts.py \
    tests/test_quota.py \
    tests/test_studio_ask.py \
    tests/test_vault_save.py \
    tests/test_voice_offline.py \
    tests/test_work_legacy.py
