# streeteasy-mcp

A local-only [Model Context Protocol](https://modelcontextprotocol.io) server for
searching public StreetEasy rental data from an MCP client.

The server deliberately supports only local stdio transport. It has no HTTP
listener, OAuth service, proxy support, configurable upstream endpoint, or
cloud-deployment mode. Requests go directly from the user's machine to the
fixed HTTPS endpoint `https://api-v6.streeteasy.com/`.

> StreetEasy's terms restrict automated data extraction. Confirm that your use
> is authorized before running this software. This project does not bypass
> CAPTCHA, PerimeterX, IP blocks, or other access controls. A blocked request is
> treated as a failure.

## Tools

| Tool | Description |
| --- | --- |
| `search_rentals` | Search active rentals by area, price, bedrooms, bathrooms, amenities, pets, and fee status. |
| `get_rental_details` | Retrieve details for a numeric listing ID returned by a search. |
| `list_areas` | Find valid StreetEasy area names and numeric codes. |
| `list_amenities` | List supported amenity filters. |

Listing descriptions and other remote fields are returned as explicitly marked,
bounded, untrusted external data. The MCP never follows listing or media URLs.

## Security model

- Local stdio only; stdout is reserved for MCP JSON-RPC.
- Fixed StreetEasy HTTPS origin and honest client identification.
- No proxy environment variables or endpoint overrides.
- Serialized, rate-limited requests with a 15-second timeout.
- Streaming response limit of 2 MiB.
- Strict input validation and bounded output normalization.
- Allowlisted generated media/link origins.
- Exact dependency versions plus patched transitive overrides.
- The reviewed lockfile flags no package with an install script; installs still
  require `npm ci --ignore-scripts` so lifecycle scripts cannot run.

The MCP SDK currently brings Express and Hono as transitive dependencies for
transports this project does not import. Their patched versions are pinned by
`overrides`; the local production entrypoint still creates no network listener.

Review `package-lock.json` and run the audit before every install:

```bash
npm audit --package-lock-only --audit-level=low
npm ci --ignore-scripts
npm run security:audit
npm test
```

## Local setup

Requirements: Node.js 20 or newer and an MCP client with local stdio support.

```bash
git clone https://github.com/Alec2435/streeteasy-mcp.git
cd streeteasy-mcp
npm audit --package-lock-only --audit-level=low
npm ci --ignore-scripts
npm run build
```

Register the built entrypoint with Claude Code:

```bash
claude mcp add streeteasy -- node "$(pwd)/dist/stdio.js"
```

Or use the equivalent local stdio configuration in another MCP client:

```json
{
  "mcpServers": {
    "streeteasy": {
      "command": "node",
      "args": ["/absolute/path/to/streeteasy-mcp/dist/stdio.js"]
    }
  }
}
```

## Testing

The default suite uses mocked network responses and makes no StreetEasy calls:

```bash
npm test
```

After the dependency audit and mocked suite pass, an explicitly enabled smoke
test performs one low-volume direct search from the current machine:

```bash
npm run test:live
```

The live test never uses a proxy or retries an access-control response.

## License

MIT, as declared in `package.json`.
