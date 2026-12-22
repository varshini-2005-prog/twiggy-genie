import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { requireBearerUser } from '@/lib/auth';
import { handleApiError } from '@/lib/http';
import { createTwiggyMcpServer } from '@/mcp/server';
import { getThreadConstraintsIfOwned } from '@/services/thread-service';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, mcp-session-id, mcp-protocol-version, x-twiggy-thread-id',
  'Access-Control-Expose-Headers': 'mcp-session-id',
};

function withCors(res: Response): Response {
  const headers = new Headers(res.headers);
  for (const [k, v] of Object.entries(CORS_HEADERS)) {
    headers.set(k, v);
  }
  return new Response(res.body, {
    status: res.status,
    statusText: res.statusText,
    headers,
  });
}

async function handleMcpRequest(req: Request): Promise<Response> {
  let user;
  try {
    user = await requireBearerUser(req);
  } catch (err) {
    return withCors(handleApiError(err));
  }

  try {
    const threadId = req.headers.get('x-twiggy-thread-id');
    const threadConstraints = await getThreadConstraintsIfOwned(user.id, threadId);

    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined, // Stateless mode for Vercel serverless
      enableJsonResponse: true,
    });

    const server = createTwiggyMcpServer(user.id, threadConstraints, threadId);
    await server.connect(transport);

    const response = await transport.handleRequest(req);
    return withCors(response);
  } catch (err) {
    return withCors(handleApiError(err));
  }
}

export async function POST(req: Request) {
  return handleMcpRequest(req);
}

export async function GET(req: Request) {
  return handleMcpRequest(req);
}

export async function DELETE(req: Request) {
  return handleMcpRequest(req);
}

export async function OPTIONS() {
  return new Response(null, {
    status: 204,
    headers: CORS_HEADERS,
  });
}
