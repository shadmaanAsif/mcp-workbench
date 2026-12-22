# Tool versioning policy

Clients (Claude, Cursor, the dashboard, your own code) are written against the tools this server lists.
Changing a tool can break them without any error on our side. This page says which changes are safe, which
break callers, and how a breaking change is made without surprising anyone.

## 1. Safe and breaking changes

| Change | Safe? | Why |
|---|---|---|
| Add a new tool | Safe | Nobody calls it yet |
| Add an **optional** argument | Safe | Old calls still match the schema |
| Add a value to an argument's `enum` | Safe | Old values still work |
| Reword a description | Safe, but the snapshot changes | Models read descriptions, so check the wording still steers them the same way |
| Remove or rename a tool | **Breaking** | Calls to the old name fail |
| Remove or rename an argument | **Breaking** | Calls that send it are rejected or ignored |
| Change an argument's type | **Breaking** | Old values no longer validate |
| Make an optional argument **required** | **Breaking** | Old calls leave it out |
| Remove a value from an `enum` | **Breaking** | Old calls send it |
| Change what a tool returns (fields removed or retyped) | **Breaking** | Callers read the result. Not checked by a test, so review it by hand |

## 2. How it is enforced

Two tests in `packages/server/test/` guard the tool list:

- **`contract.test.ts`** is a snapshot of every name, description and schema. It fails on *any* change, but
  `vitest -u` accepts the change without comment, so it cannot tell safe from breaking.
- **`tool-compat.test.ts`** compares today's tools with `tool-baseline.json`, a committed copy of what
  clients were promised. It fails only on a breaking change from the table above, and `vitest -u` does not
  touch it. Adding a tool or an optional argument passes with no edit.

So a safe change means updating the snapshot (`-u`). A breaking change cannot be made that way. It needs the
process in §3.

The baseline changes only when someone regenerates it on purpose, which is the last step of §3:

```bash
UPDATE_TOOL_BASELINE=1 pnpm --filter @mcp-workbench/server exec vitest run test/tool-compat.test.ts
```

## 3. Making a breaking change

Never edit a tool in a breaking way. Add the new shape next to the old one.

1. **Add the new tool** under a new name, for example `get_weather_v2`. Keep the old tool working as before.
2. **Announce it** in the old tool's description: begin it with `Deprecated: use get_weather_v2.` Put the
   date it will be removed on the next line. Add a line to the branch doc and the pull request.
3. **Keep the old tool for at least 30 days** after the release that carries the deprecation. Both tools
   stay in the snapshot and the baseline during that time.
4. **Remove it** after the window: delete the tool, update the snapshot with `-u`, then regenerate the
   baseline with the command in §2. The pull request that does this must say it removes a tool.

Roll back with the image tags from Stage 13.4: an earlier `sha-` tag still has the old tool.

## 4. Where this applies

It covers tools, and by the same rules the arguments of prompts (`review_code`, `compare_weather`,
`weather_report`) and the URI templates of resources. Resources and prompts are in the `contract.test.ts`
snapshot only; the compatibility test covers tools.
