# Driving universal-social from Grok Bot

universal-social is an MCP server that speaks **stdio only**. An MCP host
starts it as a child process and sends JSON-RPC over stdin/stdout. It never
opens a port, so it has to run on a machine the host can start programs on.

## Option A: MCP config (any MCP host that supports stdio servers)

```json
{
  "mcpServers": {
    "universal-social": {
      "command": "node",
      "args": ["--disable-warning=ExperimentalWarning", "/path/to/universal-social/src/mcp-server.mjs"],
      "env": { "US_DATA_DIR": "/path/to/private/folder" }
    }
  }
}
```

Leave the `X_*` credentials and `US_X_PUBLISH` out until you want live
posting. Without them every `approve_post` is a dry run.

## Option B: the CLI on the same machine

Every MCP tool is also a CLI command with the same arguments, so an assistant
with shell access on that machine can run, for example:

```sh
npm run --silent cli -- ingest --adapter bluesky --limit 25
npm run --silent cli -- rank_feed --limit 10
npm run --silent cli -- why_this --post_id <id>
npm run --silent cli -- queue_changelog
npm run --silent cli -- list_queue --status pending
npm run --silent cli -- approve_post --id 3 --approved_by "Joshua in chat"
```

## The approval rule

`approve_post` is the only tool that can publish. The assistant should show
you the exact queued text and call `approve_post` only after you say yes to
that item, recording who approved it in `approved_by`. Reject anything you do
not want with `reject_post`; rejected items can never be posted.
