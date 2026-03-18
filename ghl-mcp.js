#!/usr/bin/env node
/**
 * GHL MCP Server — GoHighLevel tools for Claude (HTTP/Streamable transport)
 * Deployed on Railway. Connects to Cowork via custom MCP connector URL.
 */

const http = require('http');
const { Server } = require('@modelcontextprotocol/sdk/server/index.js');
const { StreamableHTTPServerTransport } = require('@modelcontextprotocol/sdk/server/streamableHttp.js');
const { CallToolRequestSchema, ListToolsRequestSchema } = require('@modelcontextprotocol/sdk/types.js');
const https = require('https');

// ── Config ────────────────────────────────────────────────────────────────────
const API_KEY     = process.env.GHL_API_KEY     || 'pit-6e778b04-ac33-4e3c-80b1-20d6bbb06485';
const LOCATION_ID = process.env.GHL_LOCATION_ID || 'SKim0aEZQWmN8cZbD2rY';
const PORT        = process.env.PORT || 3001;

// ── GHL API Helper ────────────────────────────────────────────────────────────
function ghlRequest(method, path, body = null) {
  return new Promise((resolve, reject) => {
    const options = {
      hostname: 'services.leadconnectorhq.com',
      path,
      method,
      headers: {
        'Authorization': `Bearer ${API_KEY}`,
        'Version': '2021-07-28',
        'Content-Type': 'application/json',
        'Accept': 'application/json',
      },
    };

    const req = https.request(options, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        try { resolve(JSON.parse(data)); }
        catch (e) { resolve({ raw: data, statusCode: res.statusCode }); }
      });
    });

    req.on('error', reject);
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}

// ── Tool Definitions ──────────────────────────────────────────────────────────
const TOOLS = [
  {
    name: 'ghl_get_contacts',
    description: 'Search or list contacts in GoHighLevel. Returns name, email, phone, tags, and pipeline stage.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Search by name, email, or phone. Leave empty to list recent.' },
        limit: { type: 'number', description: 'How many to return (default 20, max 100)' },
      },
    },
  },
  {
    name: 'ghl_get_contact',
    description: 'Get full details for a single contact by their GHL contact ID.',
    inputSchema: {
      type: 'object',
      properties: {
        contactId: { type: 'string', description: 'GHL contact ID' },
      },
      required: ['contactId'],
    },
  },
  {
    name: 'ghl_create_contact',
    description: 'Create a new contact in GoHighLevel.',
    inputSchema: {
      type: 'object',
      properties: {
        firstName: { type: 'string' },
        lastName:  { type: 'string' },
        email:     { type: 'string' },
        phone:     { type: 'string' },
        tags:      { type: 'array', items: { type: 'string' } },
        source:    { type: 'string', description: 'Lead source label' },
      },
    },
  },
  {
    name: 'ghl_update_contact',
    description: 'Update fields on an existing contact.',
    inputSchema: {
      type: 'object',
      properties: {
        contactId: { type: 'string', description: 'GHL contact ID' },
        firstName: { type: 'string' },
        lastName:  { type: 'string' },
        email:     { type: 'string' },
        phone:     { type: 'string' },
        tags:      { type: 'array', items: { type: 'string' } },
      },
      required: ['contactId'],
    },
  },
  {
    name: 'ghl_add_tags',
    description: 'Add tags to a contact.',
    inputSchema: {
      type: 'object',
      properties: {
        contactId: { type: 'string' },
        tags:      { type: 'array', items: { type: 'string' } },
      },
      required: ['contactId', 'tags'],
    },
  },
  {
    name: 'ghl_get_custom_values',
    description: 'Get all custom values (variables) configured for this location.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'ghl_get_pipelines',
    description: 'List all sales pipelines and their stages.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'ghl_get_opportunities',
    description: 'Get pipeline opportunities. Filter by pipeline, stage, or status.',
    inputSchema: {
      type: 'object',
      properties: {
        pipelineId: { type: 'string', description: 'Filter to a specific pipeline ID' },
        status:     { type: 'string', enum: ['open', 'won', 'lost', 'abandoned'], description: 'Filter by status' },
        limit:      { type: 'number', description: 'Number to return (default 20)' },
      },
    },
  },
  {
    name: 'ghl_create_opportunity',
    description: 'Create a new opportunity (deal) in a pipeline.',
    inputSchema: {
      type: 'object',
      properties: {
        pipelineId:      { type: 'string' },
        pipelineStageId: { type: 'string' },
        contactId:       { type: 'string' },
        name:            { type: 'string', description: 'Opportunity name' },
        monetaryValue:   { type: 'number', description: 'Deal value in dollars' },
        status:          { type: 'string', enum: ['open', 'won', 'lost', 'abandoned'] },
      },
      required: ['pipelineId', 'contactId', 'name'],
    },
  },
  {
    name: 'ghl_get_conversations',
    description: 'Get message conversations for a contact.',
    inputSchema: {
      type: 'object',
      properties: {
        contactId: { type: 'string' },
      },
      required: ['contactId'],
    },
  },
  {
    name: 'ghl_send_message',
    description: 'Send an SMS or email to a contact through GoHighLevel.',
    inputSchema: {
      type: 'object',
      properties: {
        contactId: { type: 'string' },
        type:      { type: 'string', enum: ['SMS', 'Email'] },
        message:   { type: 'string' },
        subject:   { type: 'string', description: 'Email subject (required for Email type)' },
      },
      required: ['contactId', 'type', 'message'],
    },
  },
  {
    name: 'ghl_get_workflows',
    description: 'List all automation workflows in the location.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'ghl_get_location_info',
    description: 'Get details about this GoHighLevel sub-account/location.',
    inputSchema: { type: 'object', properties: {} },
  },
];

// ── MCP Server Factory ────────────────────────────────────────────────────────
function createMCPServer() {
  const server = new Server(
    { name: 'ghl-mcp', version: '2.0.0' },
    { capabilities: { tools: {} } }
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOLS }));

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: args } = request.params;

    try {
      let result;

      switch (name) {
        case 'ghl_get_contacts': {
          const limit = args?.limit || 20;
          if (args?.query) {
            result = await ghlRequest('GET', `/contacts/search/duplicate?locationId=${LOCATION_ID}&query=${encodeURIComponent(args.query)}`);
          } else {
            result = await ghlRequest('GET', `/contacts/?locationId=${LOCATION_ID}&limit=${limit}`);
          }
          break;
        }

        case 'ghl_get_contact':
          result = await ghlRequest('GET', `/contacts/${args.contactId}`);
          break;

        case 'ghl_create_contact':
          result = await ghlRequest('POST', '/contacts/', { ...args, locationId: LOCATION_ID });
          break;

        case 'ghl_update_contact': {
          const { contactId, ...updates } = args;
          result = await ghlRequest('PUT', `/contacts/${contactId}`, updates);
          break;
        }

        case 'ghl_add_tags':
          result = await ghlRequest('POST', `/contacts/${args.contactId}/tags`, { tags: args.tags });
          break;

        case 'ghl_get_custom_values':
          result = await ghlRequest('GET', `/locations/${LOCATION_ID}/customValues`);
          break;

        case 'ghl_get_pipelines':
          result = await ghlRequest('GET', `/opportunities/pipelines?locationId=${LOCATION_ID}`);
          break;

        case 'ghl_get_opportunities': {
          let path = `/opportunities/search?location_id=${LOCATION_ID}&limit=${args?.limit || 20}`;
          if (args?.pipelineId) path += `&pipeline_id=${args.pipelineId}`;
          if (args?.status)     path += `&status=${args.status}`;
          result = await ghlRequest('GET', path);
          break;
        }

        case 'ghl_create_opportunity':
          result = await ghlRequest('POST', '/opportunities/', { ...args, locationId: LOCATION_ID });
          break;

        case 'ghl_get_conversations':
          result = await ghlRequest('GET', `/conversations/search?locationId=${LOCATION_ID}&contactId=${args.contactId}`);
          break;

        case 'ghl_send_message': {
          const body = { type: args.type, message: args.message, contactId: args.contactId };
          if (args.subject) body.subject = args.subject;
          result = await ghlRequest('POST', '/conversations/messages', body);
          break;
        }

        case 'ghl_get_workflows':
          result = await ghlRequest('GET', `/workflows/?locationId=${LOCATION_ID}`);
          break;

        case 'ghl_get_location_info':
          result = await ghlRequest('GET', `/locations/${LOCATION_ID}`);
          break;

        default:
          throw new Error(`Unknown tool: ${name}`);
      }

      return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };

    } catch (err) {
      return {
        content: [{ type: 'text', text: `Error calling ${name}: ${err.message}` }],
        isError: true,
      };
    }
  });

  return server;
}

// ── HTTP Server ───────────────────────────────────────────────────────────────
const httpServer = http.createServer(async (req, res) => {
  // Health check
  if (req.method === 'GET' && req.url === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ status: 'ok', service: 'ghl-mcp' }));
    return;
  }

  // MCP endpoint — stateless mode (new server+transport per request)
  if (req.url === '/mcp') {
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    const server = createMCPServer();

    // Read body for POST requests
    let body = undefined;
    if (req.method === 'POST') {
      body = await new Promise((resolve, reject) => {
        let data = '';
        req.on('data', chunk => data += chunk);
        req.on('end', () => {
          try { resolve(JSON.parse(data)); }
          catch (e) { resolve({}); }
        });
        req.on('error', reject);
      });
    }

    await server.connect(transport);
    await transport.handleRequest(req, res, body);
    return;
  }

  res.writeHead(404, { 'Content-Type': 'text/plain' });
  res.end('Not found');
});

httpServer.listen(PORT, () => {
  console.log(`GHL MCP server running on port ${PORT}`);
  console.log(`MCP endpoint: http://localhost:${PORT}/mcp`);
  console.log(`Health check: http://localhost:${PORT}/health`);
});
