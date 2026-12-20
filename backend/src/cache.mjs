/**
 * Read-through cache in DynamoDB (items expire through the table's TTL).
 * Without CACHE_TABLE (local runs) it simply calls the producer.
 * A cache failure is logged and never fails the request.
 */
const TABLE = process.env.CACHE_TABLE;
// A slow cache must never eat the request's time budget: fail fast and fall through.
const DYNAMO_OPTIONS = Object.freeze({
  maxAttempts: 2,
  requestHandler: { connectionTimeout: 1000, requestTimeout: 1500 },
});
let docClientPromise = null;

/** The DynamoDB document client, or null when caching is off or the SDK cannot load. */
async function client() {
  if (!TABLE) return null;
  if (!docClientPromise) {
    docClientPromise = (async () => {
      const { DynamoDBClient } = await import('@aws-sdk/client-dynamodb');
      const { DynamoDBDocumentClient } = await import('@aws-sdk/lib-dynamodb');
      return DynamoDBDocumentClient.from(new DynamoDBClient(DYNAMO_OPTIONS));
    })();
  }
  try {
    return await docClientPromise;
  } catch (err) {
    // Forget the failed load so a later request can try again.
    docClientPromise = null;
    console.warn(JSON.stringify({ msg: 'cache_client_failed', error: err.name }));
    return null;
  }
}

const nowSeconds = () => Math.floor(Date.now() / 1000);

export async function cached(key, ttlSeconds, produce, shouldStore = () => true) {
  const doc = await client();
  if (doc) {
    try {
      const { GetCommand } = await import('@aws-sdk/lib-dynamodb');
      const hit = await doc.send(new GetCommand({ TableName: TABLE, Key: { pk: key } }));
      if (hit.Item && hit.Item.expiresAt > nowSeconds()) {
        return { value: JSON.parse(hit.Item.body), cache: 'hit' };
      }
    } catch (err) {
      console.warn(JSON.stringify({ msg: 'cache_read_failed', key, error: err.name }));
    }
  }

  const value = await produce();

  if (doc && shouldStore(value)) {
    try {
      const { PutCommand } = await import('@aws-sdk/lib-dynamodb');
      await doc.send(
        new PutCommand({
          TableName: TABLE,
          Item: { pk: key, body: JSON.stringify(value), expiresAt: nowSeconds() + ttlSeconds },
        }),
      );
    } catch (err) {
      console.warn(JSON.stringify({ msg: 'cache_write_failed', key, error: err.name }));
    }
  }
  return { value, cache: doc ? 'miss' : 'off' };
}
