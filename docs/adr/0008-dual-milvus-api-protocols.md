# Support explicit REST and gRPC API protocols

## Context

The first release called Milvus only through the official Node SDK's
`HttpClient` (ADR 0001). Milvus deployments expose RESTful and gRPC APIs; a
local `milvus-lite server` speaks gRPC only, while existing Local Milvus
Standalone and Zilliz Cloud profiles use REST. Deployment type and API protocol
are independent choices.

## Decision

Keep `kind: local | zilliz-cloud` as the existing deployment and credential
boundary, and add optional `protocol: rest | grpc`; an omitted protocol means
REST. The Host transport and connection check choose the official Node SDK's
`HttpClient` or `MilvusClient` adapter from the profile protocol. Both paths
expose the same read-only product operations and normalized safety checks. The
gRPC client closes its channel after each operation. Session bindings snapshot
the protocol so a protocol change does not silently switch an existing chat.

Zilliz Cloud profiles using gRPC must provide an explicit database because the
gRPC SDK otherwise injects its default database.

## Consequences

Existing REST profiles keep their behavior. The gRPC adapter maps SDK
request/response shapes onto the existing product transport. Future API
protocols belong behind the same adapter boundary rather than in individual
tools.
