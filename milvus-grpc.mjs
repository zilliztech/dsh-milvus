import { HttpClient, MilvusClient } from '@zilliz/milvus2-sdk-node'

function isSuccess(response) {
  const status = response?.status
  if (status?.code !== undefined) return status.code === 0
  return status?.error_code === 'Success' || status?.error_code === 0
}

function responseCode(response) {
  return isSuccess(response) ? 0 : (Number(response?.status?.code) || 1)
}

function pairsToObject(values) {
  if (!Array.isArray(values)) return values && typeof values === 'object' ? values : {}
  return Object.fromEntries(values
    .filter((item) => item && typeof item.key === 'string')
    .map((item) => [item.key, item.value]))
}

function grpcAddress(endpoint) {
  const url = new URL(endpoint)
  const port = url.port || (url.protocol === 'https:' ? '443' : '80')
  return `${url.hostname}:${port}`
}

function databaseField(dbName) {
  return dbName === undefined ? {} : { db_name: dbName }
}

function searchRows(response) {
  return (Array.isArray(response.results) ? response.results : []).map(({ score, ...row }) => ({
    ...row,
    ...(score === undefined ? {} : { distance: score }),
  }))
}

/**
 * Translate the plugin's HTTP-shaped client contract onto the Node SDK's
 * gRPC MilvusClient for profiles that select the gRPC API protocol.
 */
export class MilvusGrpcClient {
  constructor(client) {
    this.client = client
  }

  async listCollections() {
    const response = await this.client.listCollections()
    const data = (response.data ?? [])
      .map((collection) => typeof collection === 'string' ? collection : collection.name)
    return { code: responseCode(response), ...(isSuccess(response) ? { data } : {}) }
  }

  async describeCollection(request) {
    const database = databaseField(request.dbName)
    const [description, indexes] = await Promise.all([
      this.client.describeCollection({ collection_name: request.collectionName, ...database }),
      this.client.describeIndex({ collection_name: request.collectionName, ...database }),
    ])
    if (!isSuccess(description)) return { code: responseCode(description) }

    const schema = description.schema ?? {}
    const indexDescriptions = isSuccess(indexes) ? (indexes.index_descriptions ?? []) : []
    return {
      code: 0,
      data: {
        collectionName: description.collection_name ?? schema.name ?? request.collectionName,
        ...(schema.description ? { description: schema.description } : {}),
        fields: (schema.fields ?? []).map((field) => ({
          name: field.name,
          dataType: field.data_type,
          primaryKey: field.is_primary_key === true,
          ...(field.dim === undefined ? {} : { dim: field.dim }),
          ...(field.type_params === undefined ? {} : { params: field.type_params }),
          ...(field.is_function_output === true ? { isFunctionOutput: true } : {}),
        })),
        indexes: indexDescriptions.map((index) => {
          const params = pairsToObject(index.params)
          return {
            fieldName: index.field_name,
            ...(index.index_name ? { indexName: index.index_name } : {}),
            ...(params.index_type ? { indexType: params.index_type } : {}),
            ...(params.metric_type ? { metricType: params.metric_type } : {}),
            ...(Object.keys(params).length ? { params } : {}),
          }
        }),
        functions: (schema.functions ?? []).map(({ params, ...fn }) => {
          const normalizedParams = pairsToObject(params)
          return {
            ...fn,
            ...(Object.keys(normalizedParams).length ? { params: normalizedParams } : {}),
          }
        }),
        ...(Number.isFinite(Number(description.shards_num)) ? { shardsNum: Number(description.shards_num) } : {}),
        ...(typeof schema.enable_dynamic_field === 'boolean'
          ? { enableDynamicField: schema.enable_dynamic_field }
          : {}),
      },
    }
  }

  async getCollectionStatistics(request) {
    const response = await this.client.getCollectionStatistics({
      collection_name: request.collectionName,
      ...databaseField(request.dbName),
    })
    return {
      code: responseCode(response),
      ...(isSuccess(response) ? { data: { rowCount: Number(response.data?.row_count ?? 0) } } : {}),
    }
  }

  async getCollectionLoadState(request) {
    const params = { collection_name: request.collectionName, ...databaseField(request.dbName) }
    const [state, progress] = await Promise.all([
      this.client.getLoadState(params),
      this.client.getLoadingProgress(params),
    ])
    if (!isSuccess(state) || !isSuccess(progress)) {
      return { code: isSuccess(state) ? responseCode(progress) : responseCode(state) }
    }
    return {
      code: 0,
      data: {
        loadState: String(state.state ?? '').replace(/^LoadState/, ''),
        loadProgress: Number(progress.progress ?? 0),
      },
    }
  }

  async query(request) {
    const { collectionName, outputFields, partitionNames, dbName, ...rest } = request
    const response = await this.client.query({
      collection_name: collectionName,
      ...(outputFields === undefined ? {} : { output_fields: outputFields }),
      ...(partitionNames === undefined ? {} : { partition_names: partitionNames }),
      ...databaseField(dbName),
      ...rest,
    })
    return { code: responseCode(response), ...(isSuccess(response) ? { data: response.data } : {}) }
  }

  async get(request) {
    const { collectionName, id, outputFields, partitionNames, dbName, ...rest } = request
    const response = await this.client.get({
      collection_name: collectionName,
      ids: Array.isArray(id) ? id : [id],
      ...(outputFields === undefined ? {} : { output_fields: outputFields }),
      ...(partitionNames === undefined ? {} : { partition_names: partitionNames }),
      ...databaseField(dbName),
      ...rest,
    })
    return { code: responseCode(response), ...(isSuccess(response) ? { data: response.data } : {}) }
  }

  async search(request) {
    const { collectionName, annsField, outputFields, partitionNames, searchParams, dbName, ...rest } = request
    const params = { ...(searchParams ?? {}) }
    if (Array.isArray(rest.data) && typeof rest.data[0] === 'string' && params.metric_type === undefined) {
      params.metric_type = 'BM25'
    }
    const response = await this.client.search({
      collection_name: collectionName,
      ...(annsField === undefined ? {} : { anns_field: annsField }),
      ...(outputFields === undefined ? {} : { output_fields: outputFields }),
      ...(partitionNames === undefined ? {} : { partition_names: partitionNames }),
      ...databaseField(dbName),
      ...rest,
      ...(Object.keys(params).length ? { params } : {}),
    })
    return {
      code: responseCode(response),
      ...(isSuccess(response) ? { data: searchRows(response) } : {}),
    }
  }

  async hybridSearch(request) {
    const { collectionName, search, rerank, partitionNames, outputFields, limit, dbName } = request
    const routes = (search ?? []).map((route) => {
      const params = { ...(route.searchParams ?? {}) }
      if (Array.isArray(route.data) && typeof route.data[0] === 'string' && params.metric_type === undefined) {
        params.metric_type = 'BM25'
      }
      return {
        data: route.data,
        ...(route.annsField === undefined ? {} : { anns_field: route.annsField }),
        ...(Object.keys(params).length ? { params } : {}),
      }
    })
    const filter = (search ?? []).find((route) => route.filter !== undefined)?.filter
    const response = await this.client.hybridSearch({
      collection_name: collectionName,
      data: routes,
      ...(filter === undefined ? {} : { filter }),
      ...(rerank === undefined ? {} : { rerank }),
      limit,
      ...(partitionNames === undefined ? {} : { partition_names: partitionNames }),
      ...(outputFields === undefined ? {} : { output_fields: outputFields }),
      ...databaseField(dbName),
    })
    return {
      code: responseCode(response),
      ...(isSuccess(response) ? { data: searchRows(response) } : {}),
    }
  }

  async closeConnection() {
    const connecting = this.client.connectPromise?.catch(() => {})
    await this.client.closeConnection()
    await connecting
  }
}

export function createProfileClient(profile, options) {
  if (profile.protocol !== 'grpc') return new HttpClient(options)
  const url = new URL(options.endpoint)
  return new MilvusGrpcClient(new MilvusClient({
    address: grpcAddress(options.endpoint),
    ssl: url.protocol === 'https:',
    ...(options.database === undefined ? {} : { database: options.database }),
    ...(options.token ? { token: options.token } : {}),
    timeout: options.timeout,
  }))
}

/** Closing is best-effort cleanup; never replace the operation's result. */
export async function closeMilvusClient(client) {
  try {
    await client?.closeConnection?.()
  } catch {}
}
