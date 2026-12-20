/**
 * Read-through cache in DynamoDB (items expire through the table's TTL).
 * Without CACHE_TABLE (local runs) it simply calls the producer.
 * The cache is optional: every read and write is best-effort with a short
 * timeout, and a failure is logged and never fails or stalls the request.
 */
const READ_TIMEOUT_MS = 700;
const WRITE_TIMEOUT_MS = 700;
const CLIENT_TIMEOUT_MS = 1500;
// The SDK's own limits: work left running after one of our timeouts still ends soon.
const DYNAMO_OPTIONS = Object.freeze({
  maxAttempts: 2,
  requestHandler: { connectionTimeout: 1000, requestTimeout: 1500 },
});

const nowSeconds = () => Math.floor(Date.now() / 1000);

/** Resolve with the promise, or reject once ms have passed (the work itself is not awaited). */
function withTimeout(promise, ms, label) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(Object.assign(new Error(`${label} timed out`), { name: 'CacheTimeout' })), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function awsLoaders(table) {
  let clientPromise = null;
  return {
    loadClient: async () => {
      if (!table) return null;
      clientPromise ??= (async () => {
        const { DynamoDBClient } = await import('@aws-sdk/client-dynamodb');
        const { DynamoDBDocumentClient } = await import('@aws-sdk/lib-dynamodb');
        return DynamoDBDocumentClient.from(new DynamoDBClient(DYNAMO_OPTIONS));
      })();
      try {
        return await clientPromise;
      } catch (err) {
        // Forget the failed load so a later request can try again.
        clientPromise = null;
        throw err;
      }
    },
    loadCommands: () => import('@aws-sdk/lib-dynamodb'),
  };
}

/**
 * A cache over a document client. loadClient resolves to a client with send(command)
 * or null (caching off); loadCommands resolves to { GetCommand, PutCommand }.
 */
export function createCache({
  table,
  loadClient,
  loadCommands,
  readTimeoutMs = READ_TIMEOUT_MS,
  writeTimeoutMs = WRITE_TIMEOUT_MS,
  clientTimeoutMs = CLIENT_TIMEOUT_MS,
}) {
  async function client() {
    try {
      return await withTimeout(loadClient(), clientTimeoutMs, 'cache client');
    } catch (err) {
      console.warn(JSON.stringify({ msg: 'cache_client_failed', error: err.name }));
      return null;
    }
  }

  async function read(doc, key) {
    try {
      const hit = await withTimeout(
        (async () => {
          const { GetCommand } = await loadCommands();
          return doc.send(new GetCommand({ TableName: table, Key: { pk: key } }));
        })(),
        readTimeoutMs,
        'cache read',
      );
      if (hit?.Item && hit.Item.expiresAt > nowSeconds()) return { value: JSON.parse(hit.Item.body) };
    } catch (err) {
      console.warn(JSON.stringify({ msg: 'cache_read_failed', key, error: err.name }));
    }
    return null;
  }

  async function write(doc, key, value, ttlSeconds) {
    try {
      await withTimeout(
        (async () => {
          const { PutCommand } = await loadCommands();
          return doc.send(
            new PutCommand({
              TableName: table,
              Item: { pk: key, body: JSON.stringify(value), expiresAt: nowSeconds() + ttlSeconds },
            }),
          );
        })(),
        writeTimeoutMs,
        'cache write',
      );
    } catch (err) {
      console.warn(JSON.stringify({ msg: 'cache_write_failed', key, error: err.name }));
    }
  }

  /**
   * The cached value for key, or produce() and store it when shouldStore(value).
   * Resolves to { value, cache: 'hit' | 'miss' | 'off' }. Only produce() can reject.
   */
  async function cached(key, ttlSeconds, produce, { shouldStore = () => true } = {}) {
    const doc = await client();
    if (doc) {
      const hit = await read(doc, key);
      if (hit) return { value: hit.value, cache: 'hit' };
    }
    const value = await produce();
    if (doc && shouldStore(value)) await write(doc, key, value, ttlSeconds);
    return { value, cache: doc ? 'miss' : 'off' };
  }

  return Object.freeze({ cached });
}

const TABLE = process.env.CACHE_TABLE;
const defaultCache = createCache({ table: TABLE, ...awsLoaders(TABLE) });

export const cached = defaultCache.cached;
