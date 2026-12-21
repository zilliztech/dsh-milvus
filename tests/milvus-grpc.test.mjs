import assert from 'node:assert/strict'
import test from 'node:test'
import { closeMilvusClient, createProfileClient, MilvusGrpcClient } from '../milvus-grpc.mjs'
import { createMilvusTransport } from '../milvus-transport.mjs'

test('gRPC client maps collection facts through the existing transport', async () => {
  const calls = []
  let closed = false
  const client = new MilvusGrpcClient({
    listCollections: async () => {
      calls.push(['list'])
      return { status: { code: 0 }, data: [{ name: 'books' }] }
    },
    describeCollection: async (request) => {
      calls.push(['describe', request])
      return {
        status: { code: 0 },
        collection_name: 'books',
        shards_num: 1,
        schema: {
          name: 'books',
          description: '',
          enable_dynamic_field: false,
          fields: [
            { name: 'id', data_type: 'Int64', is_primary_key: true },
            { name: 'text', data_type: 'VarChar', type_params: [{ key: 'max_length', value: '1024' }, { key: 'enable_analyzer', value: 'true' }] },
            { name: 'dense', data_type: 'FloatVector', type_params: [{ key: 'dim', value: '3' }], dim: '3' },
            { name: 'sparse', data_type: 'SparseFloatVector', is_function_output: true },
          ],
          functions: [{
            name: 'text_bm25', type: 'BM25', input_field_names: ['text'], output_field_names: ['sparse'], params: [],
          }],
        },
      }
    },
    describeIndex: async (request) => {
      calls.push(['indexes', request])
      return {
        status: { code: 0 },
        index_descriptions: [
          { field_name: 'dense', index_name: 'dense_idx', params: [{ key: 'index_type', value: 'AUTOINDEX' }, { key: 'metric_type', value: 'COSINE' }] },
          { field_name: 'sparse', index_name: 'sparse_idx', params: [{ key: 'index_type', value: 'SPARSE_INVERTED_INDEX' }, { key: 'metric_type', value: 'BM25' }] },
        ],
      }
    },
    getCollectionStatistics: async (request) => {
      calls.push(['statistics', request])
      return { status: { code: 0 }, data: { row_count: '2' } }
    },
    getLoadState: async (request) => {
      calls.push(['load-state', request])
      return { status: { code: 0 }, state: 'LoadStateLoaded' }
    },
    getLoadingProgress: async (request) => {
      calls.push(['load-progress', request])
      return { status: { code: 0 }, progress: '100' }
    },
    closeConnection: async () => {
      closed = true
    },
  })

  const transport = createMilvusTransport({
    profile: {
      id: 'local-grpc',
      name: 'Local gRPC',
      kind: 'local',
      protocol: 'grpc',
      endpoint: 'http://127.0.0.1:19530',
      database: 'rag',
    },
    resolveCredential: async () => undefined,
    createClient: () => client,
  })

  const result = await transport.preflightCollection('books')

  assert.equal(result.kind, 'ready')
  assert.equal(result.collection.name, 'books')
  assert.equal(result.collection.rowCount, 2)
  assert.equal(result.collection.loadState, 'Loaded')
  assert.equal(result.collection.loadProgress, 100)
  assert.equal(result.collection.shardsNum, 1)
  assert.equal(result.collection.enableDynamicField, false)
  assert.deepEqual(result.collection.fields, [
    { name: 'id', dataType: 'Int64', kind: 'scalar', primaryKey: true },
    { name: 'text', dataType: 'VarChar', kind: 'scalar', primaryKey: false, analyzerEnabled: true },
    { name: 'dense', dataType: 'FloatVector', kind: 'vector', primaryKey: false, dimension: 3 },
    { name: 'sparse', dataType: 'SparseFloatVector', kind: 'vector', primaryKey: false, functionOutput: true },
  ])
  assert.deepEqual(result.collection.indexes, [
    {
      fieldName: 'dense', indexName: 'dense_idx', indexType: 'AUTOINDEX', metricType: 'COSINE',
      params: { index_type: 'AUTOINDEX', metric_type: 'COSINE' },
    },
    {
      fieldName: 'sparse', indexName: 'sparse_idx', indexType: 'SPARSE_INVERTED_INDEX', metricType: 'BM25',
      params: { index_type: 'SPARSE_INVERTED_INDEX', metric_type: 'BM25' },
    },
  ])
  assert.deepEqual(result.collection.functions, [{
    name: 'text_bm25', type: 'BM25', inputFieldNames: ['text'], outputFieldNames: ['sparse'],
  }])
  assert.deepEqual(result.collection.retrievalSchema.bm25Routes, [{
    functionName: 'text_bm25', inputField: 'text', outputField: 'sparse', indexName: 'sparse_idx', metricType: 'BM25',
  }])
  assert.equal(closed, true)
  assert.deepEqual(calls.map(([name]) => name), [
    'list', 'describe', 'indexes', 'statistics', 'load-state', 'load-progress',
  ])
  assert.deepEqual(calls.find(([name]) => name === 'describe')[1], { collection_name: 'books', db_name: 'rag' })
  assert.deepEqual(calls.find(([name]) => name === 'indexes')[1], { collection_name: 'books', db_name: 'rag' })
})

test('gRPC client translates query, get, dense, BM25 and hybrid requests and search scores', async () => {
  const calls = []
  const client = new MilvusGrpcClient({
    query: async (request) => {
      calls.push(['query', request])
      return { status: { code: 0 }, data: [{ id: '1', text: 'A' }] }
    },
    get: async (request) => {
      calls.push(['get', request])
      return { status: { code: 0 }, data: [{ id: '1', text: 'A' }] }
    },
    search: async (request) => {
      calls.push(['search', request])
      return { status: { code: 0 }, results: [{ score: 0.91, id: '1', text: 'A' }] }
    },
    hybridSearch: async (request) => {
      calls.push(['hybrid', request])
      return { status: { code: 0 }, results: [{ score: 0.3, id: '1', text: 'A' }] }
    },
  })

  assert.deepEqual(await client.query({
    collectionName: 'books', dbName: 'rag', filter: 'id > 0', outputFields: ['id', 'text'], limit: 3, partitionNames: ['recent'],
  }), { code: 0, data: [{ id: '1', text: 'A' }] })
  assert.deepEqual(await client.get({
    collectionName: 'books', id: [1], outputFields: ['id', 'text'], dbName: 'rag',
  }), { code: 0, data: [{ id: '1', text: 'A' }] })
  assert.deepEqual(await client.search({
    collectionName: 'books', data: [[0.1, 0.2]], annsField: 'dense', filter: 'id > 0',
    outputFields: ['id', 'text'], limit: 2, partitionNames: ['recent'], dbName: 'rag',
  }), { code: 0, data: [{ id: '1', text: 'A', distance: 0.91 }] })
  assert.deepEqual(await client.search({
    collectionName: 'books', data: ['exact terms'], annsField: 'sparse', outputFields: ['id'], limit: 1, dbName: 'rag',
  }), { code: 0, data: [{ id: '1', text: 'A', distance: 0.91 }] })
  assert.deepEqual(await client.hybridSearch({
    collectionName: 'books',
    search: [
      { data: [[0.1, 0.2]], annsField: 'dense', limit: 2, filter: 'id > 0' },
      { data: ['exact terms'], annsField: 'sparse', limit: 2, filter: 'id > 0' },
    ],
    rerank: { strategy: 'rrf', params: { k: 60 } },
    partitionNames: ['recent'], outputFields: ['id', 'text'], limit: 2, dbName: 'rag',
  }), { code: 0, data: [{ id: '1', text: 'A', distance: 0.3 }] })

  assert.deepEqual(calls, [
    ['query', {
      collection_name: 'books', output_fields: ['id', 'text'], partition_names: ['recent'],
      db_name: 'rag', filter: 'id > 0', limit: 3,
    }],
    ['get', {
      collection_name: 'books', ids: [1], output_fields: ['id', 'text'], db_name: 'rag',
    }],
    ['search', {
      collection_name: 'books', anns_field: 'dense', output_fields: ['id', 'text'],
      partition_names: ['recent'], db_name: 'rag', data: [[0.1, 0.2]], filter: 'id > 0', limit: 2,
    }],
    ['search', {
      collection_name: 'books', anns_field: 'sparse', output_fields: ['id'], db_name: 'rag',
      data: ['exact terms'], limit: 1, params: { metric_type: 'BM25' },
    }],
    ['hybrid', {
      collection_name: 'books',
      data: [
        { data: [[0.1, 0.2]], anns_field: 'dense' },
        { data: ['exact terms'], anns_field: 'sparse', params: { metric_type: 'BM25' } },
      ],
      filter: 'id > 0',
      rerank: { strategy: 'rrf', params: { k: 60 } },
      limit: 2,
      partition_names: ['recent'],
      output_fields: ['id', 'text'],
      db_name: 'rag',
    }],
  ])
})

test('gRPC client returns a rejected code and no rows when Milvus rejects a search', async () => {
  const client = new MilvusGrpcClient({
    search: async () => ({ status: { code: 6, reason: 'requires metric BM25' }, results: [] }),
  })

  assert.deepEqual(await client.search({
    collectionName: 'books', data: ['exact terms'], annsField: 'sparse',
  }), { code: 6 })
})

test('gRPC client trusts a non-zero numeric status code even when error_code says Success', async () => {
  const client = new MilvusGrpcClient({
    listCollections: async () => ({
      status: { code: 1, error_code: 'Success', reason: "database 'missing' does not exist" },
      data: [],
    }),
  })

  assert.deepEqual(await client.listCollections(), { code: 1 })
})

test('gRPC preflight accepts a collection that has no index', async () => {
  const client = new MilvusGrpcClient({
    listCollections: async () => ({ status: { code: 0 }, data: [{ name: 'plain' }] }),
    describeCollection: async () => ({
      status: { code: 0 },
      collection_name: 'plain',
      shards_num: 1,
      schema: {
        name: 'plain',
        fields: [
          { name: 'id', data_type: 'Int64', is_primary_key: true },
          { name: 'dense', data_type: 'FloatVector', dim: '2' },
        ],
      },
    }),
    describeIndex: async () => ({
      status: { code: 700, error_code: 'IllegalRowRecord', reason: "no index on collection 'plain'" },
      index_descriptions: [],
    }),
    getCollectionStatistics: async () => ({ status: { code: 0 }, data: { row_count: '0' } }),
    getLoadState: async () => ({ status: { code: 0 }, state: 'LoadStateNotLoad' }),
    getLoadingProgress: async () => ({ status: { code: 0 }, progress: '0' }),
    closeConnection: async () => {},
  })
  const transport = createMilvusTransport({
    profile: {
      id: 'local-grpc', name: 'Local gRPC', kind: 'local', protocol: 'grpc',
      endpoint: 'http://127.0.0.1:19530', database: 'default',
    },
    resolveCredential: async () => undefined,
    createClient: () => client,
  })

  const result = await transport.preflightCollection('plain')

  assert.equal(result.kind, 'ready')
  assert.equal(result.collection.loadState, 'NotLoad')
  assert.deepEqual(result.collection.indexes, [])
  assert.deepEqual(result.collection.retrievalSchema.bm25Routes, [])
})

test('createProfileClient routes the gRPC protocol to the gRPC client', async () => {
  const options = { endpoint: 'http://127.0.0.1:19530', database: 'default', timeout: 1000 }
  const local = createProfileClient({ kind: 'local' }, options)
  const grpc = createProfileClient({ kind: 'local', protocol: 'grpc' }, options)

  try {
    assert.equal(local.constructor.name, 'HttpClient')
    assert.ok(grpc instanceof MilvusGrpcClient)
  } finally {
    await closeMilvusClient(grpc)
  }
})
