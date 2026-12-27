import net from 'node:net';
import handler, { closeRedisClient } from '../api/sync.js';

let passed = 0;
let failed = 0;

function assert(condition, message) {
  if (condition) {
    console.log(`? PASS: ${message}`);
    passed++;
  } else {
    console.error(`? FAIL: ${message}`);
    failed++;
  }
}

function createMockReqRes(options = {}) {
  const req = {
    method: options.method || 'GET',
    headers: options.headers || {},
    query: options.query || {},
    body: options.body || null
  };

  let statusCode = 200;
  let responseData = null;
  let headersSet = {};

  const res = {
    setHeader: (name, val) => { headersSet[name] = val; },
    status: (code) => {
      statusCode = code;
      return res;
    },
    json: (data) => {
      responseData = data;
      return res;
    },
    end: () => res,
    getStatusCode: () => statusCode,
    getData: () => responseData
  };

  return { req, res };
}

async function runTests() {
  console.log('--- Running /api/sync ioredis Integration Tests ---');

  // Test 1: Missing auth header -> 401
  {
    const { req, res } = createMockReqRes({ method: 'GET' });
    await handler(req, res);
    assert(res.getStatusCode() === 401, 'Rejects unauthenticated requests with 401');
  }

  // Test 2: Invalid sync key length -> 401
  {
    const { req, res } = createMockReqRes({
      method: 'GET',
      headers: { authorization: 'Bearer short' }
    });
    await handler(req, res);
    assert(res.getStatusCode() === 401, 'Rejects short sync keys with 401');
  }

  // Test 3: Ping in local dev mode -> 200 with In-Memory provider
  {
    delete process.env.VERCEL;
    delete process.env.NODE_ENV;
    delete process.env.REDIS_URL;

    const { req, res } = createMockReqRes({
      method: 'GET',
      headers: { authorization: 'Bearer crono_test_key_12345' },
      query: { action: 'ping' }
    });
    await handler(req, res);
    assert(res.getStatusCode() === 200, 'Ping succeeds in local dev mode');
    assert(res.getData()?.provider === 'In-Memory (Dev)', 'Ping reports In-Memory provider in dev');
  }

  // Test 4: Dev Push & Pull
  {
    const syncKey = 'crono_test_key_dev12345';
    const payload = {
      tasks: [{ id: '01TASK1', title: 'Test Task' }],
      tags: [{ id: '01TAG1', name: 'Work' }],
      dependencies: [],
      time_logs: [],
      settings: { theme: 'dark' }
    };

    // Push
    const { req: pushReq, res: pushRes } = createMockReqRes({
      method: 'POST',
      headers: { authorization: `Bearer ${syncKey}` },
      body: payload
    });
    await handler(pushReq, pushRes);
    assert(pushRes.getStatusCode() === 200, 'Push succeeds in local dev mode');
    assert(Boolean(pushRes.getData()?._synced_at), 'Push returns _synced_at timestamp');

    // Metadata
    const { req: metaReq, res: metaRes } = createMockReqRes({
      method: 'GET',
      headers: { authorization: `Bearer ${syncKey}` },
      query: { action: 'metadata' }
    });
    await handler(metaReq, metaRes);
    assert(metaRes.getStatusCode() === 200, 'Metadata endpoint succeeds');
    assert(metaRes.getData()?.taskCount === 1, 'Metadata returns taskCount = 1');

    // Pull
    const { req: pullReq, res: pullRes } = createMockReqRes({
      method: 'GET',
      headers: { authorization: `Bearer ${syncKey}` }
    });
    await handler(pullReq, pullRes);
    assert(pullRes.getStatusCode() === 200, 'Pull succeeds in local dev mode');
    assert(pullRes.getData()?.data?.tasks?.length === 1, 'Pull returns saved tasks');
  }

  // Test 5: Production without Redis env vars -> 503 error
  {
    process.env.VERCEL = '1';
    delete process.env.REDIS_URL;

    const { req, res } = createMockReqRes({
      method: 'GET',
      headers: { authorization: 'Bearer crono_prod_test_key' },
      query: { action: 'ping' }
    });
    await handler(req, res);
    assert(res.getStatusCode() === 503, 'Returns 503 in Vercel production if REDIS_URL is missing');
    assert(res.getData()?.error.includes('Missing REDIS_URL'), 'Returns helpful error message naming REDIS_URL');
  }

  // Test 6: TCP Redis Server Integration (ioredis)
  {
    const tcpStore = new Map();
    const activeSockets = new Set();

    /**
     * Minimal RESP array parser that extracts complete commands from a buffer.
     * Returns { commands: Array<Array<string>>, rest: string }.
     */
    function parseRespCommands(buf) {
      const commands = [];
      let offset = 0;

      while (offset < buf.length) {
        if (buf[offset] !== '*') {
          // Inline command fallback
          const nl = buf.indexOf('\r\n', offset);
          if (nl === -1) break;
          commands.push(buf.slice(offset, nl).trim().split(/\s+/));
          offset = nl + 2;
          continue;
        }

        const firstNl = buf.indexOf('\r\n', offset);
        if (firstNl === -1) break;
        const count = parseInt(buf.slice(offset + 1, firstNl), 10);
        let pos = firstNl + 2;
        const args = [];
        let incomplete = false;

        for (let i = 0; i < count; i++) {
          if (pos >= buf.length || buf[pos] !== '$') {
            incomplete = true;
            break;
          }
          const lenNl = buf.indexOf('\r\n', pos);
          if (lenNl === -1) {
            incomplete = true;
            break;
          }
          const byteLen = parseInt(buf.slice(pos + 1, lenNl), 10);
          const dataStart = lenNl + 2;
          // Use Buffer for accurate byte-length slicing
          const remainingBuf = Buffer.from(buf.slice(dataStart), 'utf8');
          if (remainingBuf.length < byteLen + 2) {
            incomplete = true;
            break;
          }
          const argStr = remainingBuf.subarray(0, byteLen).toString('utf8');
          args.push(argStr);
          pos = dataStart + argStr.length + 2;
        }

        if (incomplete) break;
        commands.push(args);
        offset = pos;
      }

      return { commands, rest: buf.slice(offset) };
    }

    const mockTcpRedisServer = net.createServer((socket) => {
      activeSockets.add(socket);
      socket.on('close', () => activeSockets.delete(socket));

      let buffer = '';
      socket.on('data', (chunk) => {
        buffer += chunk.toString('utf8');
        const { commands, rest } = parseRespCommands(buffer);
        buffer = rest;

        for (const args of commands) {
          const cmd = (args[0] || '').toUpperCase();
          if (cmd === 'PING') {
            socket.write('+PONG\r\n');
          } else if (cmd === 'INFO') {
            const info = 'redis_version:7.0.0\r\nloading:0\r\n';
            socket.write(`$${Buffer.byteLength(info)}\r\n${info}\r\n`);
          } else if (cmd === 'CLIENT' || cmd === 'HELLO' || cmd === 'COMMAND' || cmd === 'SELECT') {
            socket.write('+OK\r\n');
          } else if (cmd === 'QUIT') {
            socket.write('+OK\r\n');
            socket.end();
          } else if (cmd === 'SET' && args.length >= 3) {
            tcpStore.set(args[1], args[2]);
            socket.write('+OK\r\n');
          } else if (cmd === 'GET' && args.length >= 2) {
            const val = tcpStore.get(args[1]);
            if (val !== undefined) {
              socket.write(`$${Buffer.byteLength(val)}\r\n${val}\r\n`);
            } else {
              socket.write('$-1\r\n');
            }
          } else {
            socket.write('+OK\r\n');
          }
        }
      });
    });

    await new Promise(resolve => mockTcpRedisServer.listen(0, '127.0.0.1', resolve));
    const tcpPort = mockTcpRedisServer.address().port;

    process.env.REDIS_URL = `redis://127.0.0.1:${tcpPort}`;
    process.env.VERCEL = '1';

    try {
      // 6a: Ping TCP Redis
      const { req: pingReq, res: pingRes } = createMockReqRes({
        method: 'GET',
        headers: { authorization: 'Bearer crono_tcp_test_key' },
        query: { action: 'ping' }
      });
      await handler(pingReq, pingRes);
      assert(pingRes.getStatusCode() === 200, 'Ping succeeds with TCP REDIS_URL');
      assert(pingRes.getData()?.provider.includes('Redis Cloud (Online)'), 'Provider reports Redis Cloud (Online)');

      // 6b: Push via TCP Redis
      const tcpPayload = {
        tasks: [{ id: '01TCP1', title: 'TCP Task via REDIS_URL' }],
        tags: [{ id: '01TAG_TCP', name: 'RedisCloud' }],
        dependencies: [],
        time_logs: [],
        settings: { accent_color: '#6366F1' }
      };
      const { req: pushReq, res: pushRes } = createMockReqRes({
        method: 'POST',
        headers: { authorization: 'Bearer crono_tcp_test_key' },
        body: tcpPayload
      });
      await handler(pushReq, pushRes);
      assert(pushRes.getStatusCode() === 200, 'Push via TCP REDIS_URL succeeds');

      // 6c: Pull via TCP Redis
      const { req: pullReq, res: pullRes } = createMockReqRes({
        method: 'GET',
        headers: { authorization: 'Bearer crono_tcp_test_key' }
      });
      await handler(pullReq, pullRes);
      assert(pullRes.getStatusCode() === 200, 'Pull via TCP REDIS_URL succeeds');
      assert(pullRes.getData()?.data?.tasks?.[0]?.title === 'TCP Task via REDIS_URL', 'Retrieved task matches pushed TCP data');
    } finally {
      await closeRedisClient();
      for (const s of activeSockets) s.destroy();
      await new Promise(resolve => mockTcpRedisServer.close(resolve));
    }
  }

  console.log(`\n=== TEST SUMMARY: ${passed} Passed, ${failed} Failed ===`);
  if (failed > 0) process.exit(1);
}

runTests().catch(err => {
  console.error('Fatal test runner error:', err);
  process.exit(1);
});
