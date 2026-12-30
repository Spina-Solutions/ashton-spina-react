/**
 * /api/mcp: the internal MCP endpoint (server/mcp/mcp-server.ts). One bearer key, MCP_API_KEY,
 * generated in Secrets Manager by cdk/lib/vike-stack.ts. Without the key set the endpoint is
 * closed. Stateless JSON responses, so it fits a Lambda behind API Gateway.
 */
import type { Context } from 'hono'
import { hasBearerKey } from '../bearer-key'

export async function mcpHandler(c: Context): Promise<Response> {
  if (!hasBearerKey(c.req.header('authorization'), process.env.MCP_API_KEY)) return c.json({ error: 'unauthorized' }, 401)
  if (c.req.method !== 'POST') {
    return c.json({ jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed: send JSON-RPC requests with POST.' }, id: null }, 405, { Allow: 'POST' })
  }
  const { WebStandardStreamableHTTPServerTransport } = await import('@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js')
  const { createSiteMcpServer } = await import('./mcp-server')
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
  const server = createSiteMcpServer()
  await server.connect(transport)
  return transport.handleRequest(c.req.raw)
}
