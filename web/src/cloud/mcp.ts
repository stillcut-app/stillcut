// Safe to copy from either Settings or the public guide. Never interpolate
// the connected origin, a real project ID, local path, or any secret.
export const mcpGuide = 'https://github.com/stillcut-app/stillcut/blob/main/docs/mcp.md'
export const mcpExample = `{
  "mcpServers": {
    "stillcut": {
      "command": "node",
      "args": ["/path/to/stillcut/tools/mcp/server.mjs"],
      "env": {
        "STILLCUT_MCP_ORIGIN": "https://capture.example.org",
        "STILLCUT_MCP_PROJECTS": "AAAAAAAAAAAAAAAAAAAAAA",
        "STILLCUT_MCP_WRITE": "0"
      }
    }
  }
}`
