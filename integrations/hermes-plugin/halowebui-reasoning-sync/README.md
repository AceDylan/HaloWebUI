# HaloWebUI reasoning-effort sync for Hermes

This user-installable Hermes plugin reads HaloWebUI's current Message Gateway
default reasoning effort before Codex Responses and OpenAI-compatible Chat
Completions model API calls. It uses `llm_request` middleware to update only the
effective outbound provider request; it does not alter user or system messages.

The request's session id travels along (`?session_id=…`). A HaloWebUI web chat's
Hermes session is its chat id, so a chat that picked its own 思考强度 in the
composer's Hermes panel gets that level; every other session (Telegram, QQ, a
temporary chat, a chat that picked none) gets the default. An older HaloWebUI
ignores the parameter and answers the default.

The endpoint defaults to:

```text
http://127.0.0.1:3000/api/v1/haloclaw/runtime/reasoning-effort
```

Override it in the Hermes gateway service environment when needed:

```bash
export HALOWEBUI_REASONING_SYNC_URL=http://127.0.0.1:3000/api/v1/haloclaw/runtime/reasoning-effort
```

Requests use a short timeout and fail open. Values outside
`none|low|medium|high|xhigh|max`, malformed responses, and connection failures
leave the original Hermes request unchanged. There is no cache: each LLM
request in a supported API mode reads the endpoint again. Other API modes,
including Anthropic Messages and Bedrock Converse, are left unchanged without
calling the endpoint. So are native Gemini endpoints (Google's or a base URL
ending in `/v1beta`, such as `gemini-chat`): Hermes' native Gemini client
ignores the field, and middleware results replace each other (the plugin loaded
last wins), so returning a request there could undo the rewrite
`halowebui-run-guard` makes to the same request.

## Logs

One line when a request's effort is actually changed (`reasoning effort high ->
medium (chat_completions, model gpt-chat)`, INFO; an unchanged one is DEBUG), and
a WARNING at most every 10 minutes while HaloWebUI cannot be read (the request then
keeps its own effort). `grep halowebui-reasoning-sync ~/.hermes/logs/agent.log`.

## Install

From the HaloWebUI repository, either symlink the plugin:

```bash
mkdir -p ~/.hermes/plugins
ln -s "$PWD/integrations/hermes-plugin/halowebui-reasoning-sync" \
  ~/.hermes/plugins/halowebui-reasoning-sync
```

or copy it:

```bash
mkdir -p ~/.hermes/plugins
cp -R integrations/hermes-plugin/halowebui-reasoning-sync \
  ~/.hermes/plugins/halowebui-reasoning-sync
```

Add the plugin name to `~/.hermes/config.yaml`, preserving any plugins already
enabled:

```yaml
plugins:
  enabled:
    - halowebui-reasoning-sync
```

Reload or restart the Hermes gateway service once after installing/enabling the
plugin so the gateway process discovers it. After that one reload, saving a new
reasoning effort in HaloWebUI applies to the next LLM request; setting changes
do not require another Hermes service reload.
