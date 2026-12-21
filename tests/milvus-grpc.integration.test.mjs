import assert from 'node:assert/strict'
import test from 'node:test'
import { checkMilvusProfile } from '../connection-check.mjs'
import { createMilvusTransport } from '../milvus-transport.mjs'

const endpoint = process.env.MILVUS_GRPC_TEST_ENDPOINT
const database = process.env.MILVUS_TEST_DATABASE ?? 'default'

test('gRPC protocol reaches a real Milvus gRPC server', {
  skip: endpoint ? false : 'Set MILVUS_GRPC_TEST_ENDPOINT to run against a real Milvus gRPC server.',
}, async () => {
  const profile = {
    id: 'integration-grpc',
    name: 'Integration gRPC',
    kind: 'local',
    protocol: 'grpc',
    endpoint,
    database,
  }

  const result = await checkMilvusProfile(profile, { resolveCredential: async () => undefined })
  assert.equal(result.state, 'ready', result.message)

  const transport = createMilvusTransport({ profile, resolveCredential: async () => undefined })
  const listed = await transport.listCollections()
  assert.equal(listed.kind, 'ready', listed.message)
  assert.ok(Array.isArray(listed.collections))
})
