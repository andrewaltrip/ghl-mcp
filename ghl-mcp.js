#!/usr/bin/env node
/**
 * GHL MCP Server v3.0 — Multi-location support
 *
 * Each SIS client has their own GHL sub-account (location). Configure via Railway env vars:
 *
 *   Single / default location (backward compat):
 *     GHL_API_KEY=pit-xxx
 *     GHL_LOCATION_ID=SKim...
 *
 *   Additional client locations:
 *     GHL_LOC_{NAME}_KEY=pit-yyy
 *     GHL_LOC_{NAME}_ID=abc123
 *
 *   Example for a client named "clinic_a":
 *     GHL_LOC_CLINIC_A_KEY=pit-...
 *     GHL_LOC_CLINIC_A_ID=loc-...
 *
 *   To add a new client: add those two env vars in Railway → Redeploy → done.
 */

const http  = require('http');
const https = require('https');
const { Server }                       = require('@modelcontextprotocol/sdk/server/index.js');
const { StreamableHTTPServerTransport } = require('@modelcontextprotocol/sdk/server/streamableHttp.js');
const { CallToolRequestSchema, ListToolsRequestSchema } = require('@modelcontextprotocol/sdk/types.js');

const PORT = process.env.PORT || 3001;

// ── Multi-location config ─────────────────────────────────────────────────────

function loadLocations() {
  const locations = {};

  // Multi-location pattern: GHL_LOC_{NAME}_KEY + GHL_LOC_{NAME}_ID
  for (const [key, val] of Object.entries(process.env)) {
    const match = key.match(/^GHL_LOC_(.+)_KEY$/);
    if (match) {
      const envName    = match[1];                                        // e.g. "CLINIC_A"
      const locationId = process.env[`GHL_LOC_${envName}_ID`];
      if (locationId) {
        const slug = envName.toLowerCase();                              // e.g. "clinic_a"
        locations[slug] = {
          apiKey:      val,
          locationId,
          displayName: envName.toLowerCase().replace(/_/g, ' '),        // "clinic a"
          slug,
        };
      }
    }
  }

  // Backward compat: single-location GHL_API_KEY + GHL_LOCATION_ID
  if (process.env.GHL_API_KEY) {
    locations['default'] = {
      apiKey:      process.env.GHL_API_KEY,
      locationId:  process.env.GHL_LOCATION_ID || 'SKim0aEZQWmN8cZbD2rY',
      displayName: 'default',
      slug:        'default',
    };
  }

  return locations;
}

function resolveLocation(args) {
  const locations = loadLocations();

  if (Object.keys(locations).length === 0) {
    throw new Error('No GHL locations configured. Add GHL_API_KEY or GHL_LOC_*_KEY env vars in Railway.');
  }

  if (args?.location) {
    const slug = args.location.toLowerCase().replace(/\s+/g, '_');
    const loc  = locations[slug] || locations[args.location.toLowerCase()];
    if (!loc) {
      const available = Object.keys(locations).join(', ');
      throw new Error(`Location "${args.location}" not found. Available: ${available}`);
    }
    return loc;
  }

  // Default: prefer 'default', fall back to first configured
  return locations['default'] || Object.values(locations)[0];
}

// ── GHL API Helper ────────────────────────────────────────────────────────────

function ghlRequest(method, path, body, apiKey) {
  return new Promise((resolve, reject) => {
    const options = {
      hostname: 'services.leadconnectorhq.com',
      path,
      method,
      headers: {
        'Authorization': `Bearer ${apiKey}`,
        'Version':       '2021-07-28',
        'Content-Type':  'application/json',
        'Accept':        'application/json',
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

// ── Shared location param (added to every tool) ───────────────────────────────

const LOC_PARAM = {
  location: {
    type: 'string',
    description: 'Client location name (e.g. "default", "clinic_a"). Omit to use the default location.',
  },
};

// ── Tool Definitions ──────────────────────────────────────────────────────────

const TOOLS = [
  // ── Location management ────────────────────────────────────────────────────
  {
    name: 'ghl_list_locations',
    description: 'List all configured GHL client locations and the Railway env var names needed to add a new one.',
    inputSchema: { type: 'object', properties: {} },
  },

  // ── Location write ────────────────────────────────────────────────────────
  {
    name: 'ghl_update_location',
    description: 'Update the GHL sub-account/location settings — business name, address, phone, email, website, timezone. Use this during client onboarding to replace demo info with real client info.',
    inputSchema: {
      type: 'object',
      properties: {
        name:       { type: 'string', description: 'Business name (updates both location name and business.name)' },
        address:    { type: 'string', description: 'Street address' },
        city:       { type: 'string' },
        state:      { type: 'string', description: 'State abbreviation (e.g. CO, FL)' },
        postalCode: { type: 'string' },
        phone:      { type: 'string', description: 'Main phone number in E.164 format (+1xxxxxxxxxx)' },
        email:      { type: 'string' },
        website:    { type: 'string' },
        timezone:   { type: 'string', description: 'IANA timezone (e.g. US/Mountain, US/Eastern)' },
        ...LOC_PARAM,
      },
    },
  },
  {
    name: 'ghl_update_custom_value',
    description: 'Update a single custom value (variable) in a GHL location by its name. This is the primary tool for client onboarding — use it to replace demo placeholder text with real client info. Returns the updated value.',
    inputSchema: {
      type: 'object',
      properties: {
        valueName: {
          type: 'string',
          description: 'The custom value name (e.g. "sis_biz_name", "clinic_phone", "sis_hours"). Must match exactly.',
        },
        value: {
          type: 'string',
          description: 'The new value to set.',
        },
        ...LOC_PARAM,
      },
      required: ['valueName', 'value'],
    },
  },

  // ── Contacts ───────────────────────────────────────────────────────────────
  {
    name: 'ghl_get_contacts',
    description: 'Search or list contacts in a GoHighLevel location. Returns name, email, phone, tags, pipeline stage.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Search by name, email, or phone. Leave empty to list recent.' },
        limit: { type: 'number', description: 'How many to return (default 20, max 100)' },
        ...LOC_PARAM,
      },
    },
  },
  {
    name: 'ghl_get_contact',
    description: 'Get full details for a single GHL contact by ID.',
    inputSchema: {
      type: 'object',
      properties: {
        contactId: { type: 'string', description: 'GHL contact ID' },
        ...LOC_PARAM,
      },
      required: ['contactId'],
    },
  },
  {
    name: 'ghl_create_contact',
    description: 'Create a new contact in a GoHighLevel location.',
    inputSchema: {
      type: 'object',
      properties: {
        firstName: { type: 'string' },
        lastName:  { type: 'string' },
        email:     { type: 'string' },
        phone:     { type: 'string' },
        tags:      { type: 'array', items: { type: 'string' } },
        source:    { type: 'string', description: 'Lead source label' },
        ...LOC_PARAM,
      },
    },
  },
  {
    name: 'ghl_update_contact',
    description: 'Update fields on an existing GHL contact.',
    inputSchema: {
      type: 'object',
      properties: {
        contactId: { type: 'string', description: 'GHL contact ID' },
        firstName: { type: 'string' },
        lastName:  { type: 'string' },
        email:     { type: 'string' },
        phone:     { type: 'string' },
        tags:      { type: 'array', items: { type: 'string' } },
        ...LOC_PARAM,
      },
      required: ['contactId'],
    },
  },
  {
    name: 'ghl_add_tags',
    description: 'Add tags to a GHL contact.',
    inputSchema: {
      type: 'object',
      properties: {
        contactId: { type: 'string' },
        tags:      { type: 'array', items: { type: 'string' } },
        ...LOC_PARAM,
      },
      required: ['contactId', 'tags'],
    },
  },
  {
    name: 'ghl_remove_tags',
    description: 'Remove specific tags from a GHL contact.',
    inputSchema: {
      type: 'object',
      properties: {
        contactId: { type: 'string' },
        tags:      { type: 'array', items: { type: 'string' }, description: 'Tags to remove' },
        ...LOC_PARAM,
      },
      required: ['contactId', 'tags'],
    },
  },

  // ── Location / Custom values ───────────────────────────────────────────────
  {
    name: 'ghl_get_custom_values',
    description: 'Get all custom values (variables) configured for a GHL location.',
    inputSchema: { type: 'object', properties: { ...LOC_PARAM } },
  },
  {
    name: 'ghl_get_location_info',
    description: 'Get full details about a GHL sub-account/location — name, address, phone, timezone, settings.',
    inputSchema: { type: 'object', properties: { ...LOC_PARAM } },
  },

  // ── Pipelines & Opportunities ──────────────────────────────────────────────
  {
    name: 'ghl_get_pipelines',
    description: 'List all sales pipelines and their stages for a location.',
    inputSchema: { type: 'object', properties: { ...LOC_PARAM } },
  },
  {
    name: 'ghl_get_opportunities',
    description: 'Get pipeline opportunities. Filter by pipeline, stage, or status.',
    inputSchema: {
      type: 'object',
      properties: {
        pipelineId: { type: 'string', description: 'Filter to a specific pipeline ID' },
        status:     { type: 'string', enum: ['open', 'won', 'lost', 'abandoned'] },
        limit:      { type: 'number', description: 'Number to return (default 20)' },
        ...LOC_PARAM,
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
        ...LOC_PARAM,
      },
      required: ['pipelineId', 'contactId', 'name'],
    },
  },

  // ── Conversations / Messaging ──────────────────────────────────────────────
  {
    name: 'ghl_get_conversations',
    description: 'Get message conversations for a GHL contact.',
    inputSchema: {
      type: 'object',
      properties: {
        contactId: { type: 'string' },
        ...LOC_PARAM,
      },
      required: ['contactId'],
    },
  },
  {
    name: 'ghl_send_message',
    description: 'Send an SMS or email to a GHL contact.',
    inputSchema: {
      type: 'object',
      properties: {
        contactId: { type: 'string' },
        type:      { type: 'string', enum: ['SMS', 'Email'] },
        message:   { type: 'string' },
        subject:   { type: 'string', description: 'Email subject (required for Email)' },
        ...LOC_PARAM,
      },
      required: ['contactId', 'type', 'message'],
    },
  },

  // ── Workflows ──────────────────────────────────────────────────────────────
  {
    name: 'ghl_get_workflows',
    description: 'List all automation workflows in a GHL location.',
    inputSchema: { type: 'object', properties: { ...LOC_PARAM } },
  },
];

// ── MCP Server Factory ────────────────────────────────────────────────────────

function createMCPServer() {
  const server = new Server(
    { name: 'ghl-mcp', version: '3.0.0' },
    { capabilities: { tools: {} } }
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOLS }));

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: args } = request.params;

    try {
      let result;

      switch (name) {

        // ── Location management ──────────────────────────────────────────────
        case 'ghl_list_locations': {
          const locations = loadLocations();
          const list = Object.values(locations).map(l => ({
            slug:        l.slug,
            displayName: l.displayName,
            locationId:  l.locationId,
            railwayEnvVars: {
              key:        `GHL_LOC_${l.slug.toUpperCase()}_KEY`,
              locationId: `GHL_LOC_${l.slug.toUpperCase()}_ID`,
            },
          }));
          result = {
            count: list.length,
            locations: list,
            howToAddNew: 'In Railway → your ghl-mcp service → Variables, add: GHL_LOC_{NAME}_KEY=pit-xxx and GHL_LOC_{NAME}_ID=loc-yyy. Then redeploy.',
          };
          break;
        }

        // ── Contacts ────────────────────────────────────────────────────────
        case 'ghl_get_contacts': {
          const loc   = resolveLocation(args);
          const limit = args?.limit || 20;
          if (args?.query) {
            result = await ghlRequest('GET', `/contacts/search/duplicate?locationId=${loc.locationId}&query=${encodeURIComponent(args.query)}`, null, loc.apiKey);
          } else {
            result = await ghlRequest('GET', `/contacts/?locationId=${loc.locationId}&limit=${limit}`, null, loc.apiKey);
          }
          break;
        }

        case 'ghl_get_contact': {
          const loc = resolveLocation(args);
          result = await ghlRequest('GET', `/contacts/${args.contactId}`, null, loc.apiKey);
          break;
        }

        case 'ghl_create_contact': {
          const loc   = resolveLocation(args);
          const { location: _l, ...fields } = args || {};
          result = await ghlRequest('POST', '/contacts/', { ...fields, locationId: loc.locationId }, loc.apiKey);
          break;
        }

        case 'ghl_update_contact': {
          const loc  = resolveLocation(args);
          const { contactId, location: _l, ...updates } = args;
          result = await ghlRequest('PUT', `/contacts/${contactId}`, updates, loc.apiKey);
          break;
        }

        case 'ghl_add_tags': {
          const loc = resolveLocation(args);
          result = await ghlRequest('POST', `/contacts/${args.contactId}/tags`, { tags: args.tags }, loc.apiKey);
          break;
        }

        case 'ghl_remove_tags': {
          const loc = resolveLocation(args);
          result = await ghlRequest('DELETE', `/contacts/${args.contactId}/tags`, { tags: args.tags }, loc.apiKey);
          break;
        }

        // ── Location / Custom values ─────────────────────────────────────────
        case 'ghl_update_location': {
          const loc = resolveLocation(args);
          const { location: _l, ...fields } = args || {};
          const body = {};
          if (fields.name)       { body.name = fields.name; body.business = { name: fields.name }; }
          if (fields.address)    body.address    = fields.address;
          if (fields.city)       body.city       = fields.city;
          if (fields.state)      body.state      = fields.state;
          if (fields.postalCode) body.postalCode = fields.postalCode;
          if (fields.phone)      body.phone      = fields.phone;
          if (fields.email)      body.email      = fields.email;
          if (fields.website)    body.website    = fields.website;
          if (fields.timezone)   body.timezone   = fields.timezone;
          result = await ghlRequest('PUT', `/locations/${loc.locationId}`, body, loc.apiKey);
          break;
        }

        case 'ghl_update_custom_value': {
          const loc = resolveLocation(args);
          const cvList = await ghlRequest('GET', `/locations/${loc.locationId}/customValues`, null, loc.apiKey);
          const allValues = cvList.customValues || [];
          const match = allValues.find(cv => cv.name === args.valueName);
          if (!match) {
            const names = allValues.map(cv => cv.name).join(', ');
            throw new Error(`Custom value "${args.valueName}" not found. Available: ${names}`);
          }
          result = await ghlRequest('PUT', `/locations/${loc.locationId}/customValues/${match.id}`, {
            name:  match.name,
            value: args.value,
          }, loc.apiKey);
          result._updated = { name: match.name, oldValue: match.value, newValue: args.value };
          break;
        }

        case 'ghl_get_custom_values': {
          const loc = resolveLocation(args);
          result = await ghlRequest('GET', `/locations/${loc.locationId}/customValues`, null, loc.apiKey);
          break;
        }

        case 'ghl_get_location_info': {
          const loc = resolveLocation(args);
          result = await ghlRequest('GET', `/locations/${loc.locationId}`, null, loc.apiKey);
          break;
        }

        // ── Pipelines & Opportunities ────────────────────────────────────────
        case 'ghl_get_pipelines': {
          const loc = resolveLocation(args);
          result = await ghlRequest('GET', `/opportunities/pipelines?locationId=${loc.locationId}`, null, loc.apiKey);
          break;
        }

        case 'ghl_get_opportunities': {
          const loc  = resolveLocation(args);
          let path = `/opportunities/search?location_id=${loc.locationId}&limit=${args?.limit || 20}`;
          if (args?.pipelineId) path += `&pipeline_id=${args.pipelineId}`;
          if (args?.status)     path += `&status=${args.status}`;
          result = await ghlRequest('GET', path, null, loc.apiKey);
          break;
        }

        case 'ghl_create_opportunity': {
          const loc = resolveLocation(args);
          const { location: _l, ...fields } = args || {};
          result = await ghlRequest('POST', '/opportunities/', { ...fields, locationId: loc.locationId }, loc.apiKey);
          break;
        }

        // ── Conversations / Messaging ────────────────────────────────────────
        case 'ghl_get_conversations': {
          const loc = resolveLocation(args);
          result = await ghlRequest('GET', `/conversations/search?locationId=${loc.locationId}&contactId=${args.contactId}`, null, loc.apiKey);
          break;
        }

        case 'ghl_send_message': {
          const loc  = resolveLocation(args);
          const body = { type: args.type, message: args.message, contactId: args.contactId };
          if (args.subject) body.subject = args.subject;
          result = await ghlRequest('POST', '/conversations/messages', body, loc.apiKey);
          break;
        }

        // ── Workflows ────────────────────────────────────────────────────────
        case 'ghl_get_workflows': {
          const loc = resolveLocation(args);
          result = await ghlRequest('GET', `/workflows/?locationId=${loc.locationId}`, null, loc.apiKey);
          break;
        }

        default:
          throw new Error(`Unknown tool: ${name}`);
      }

      return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };

    } catch (err) {
      return {
        content: [{ type: 'text', text: `Error in ${name}: ${err.message}` }],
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
    const locations = loadLocations();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      status:         'ok',
      service:        'ghl-mcp',
      version:        '3.0.0',
      locationCount:  Object.keys(locations).length,
      locations:      Object.keys(locations),
    }));
    return;
  }

  // MCP endpoint — stateless (new server+transport per request)
  if (req.url === '/mcp') {
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    const server    = createMCPServer();

    let body;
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
  const locations = loadLocations();
  console.log(`GHL MCP v3.0 running on port ${PORT}`);
  console.log(`Locations configured: ${Object.keys(locations).join(', ') || 'none'}`);
  console.log(`MCP endpoint: http://localhost:${PORT}/mcp`);
  console.log(`Health: http://localhost:${PORT}/health`);
});
