import type { FormName } from '../index.ts';

export interface Fixture {
  label: string;
  form: FormName;
  file: string;
  text: string;
  firstLine?: number;
}

export const fixtures: Fixture[] = [
  {
    label: 'Code excerpt', form: 'code', file: 'sets.rs', firstLine: 38,
    text: `pub fn pool_distance(laps: u16, length_m: u16) -> u32 {
    // The watch counts lengths, even when the swimmer rests.
    let metres = u32::from(laps) * u32::from(length_m);
    metres
}`,
  },
  {
    label: 'Unified diff', form: 'diff', file: 'distance.patch',
    text: `diff --git a/distance.py b/distance.py
--- a/distance.py
+++ b/distance.py
@@ -14,2 +14,4 @@
 def longest_set(sets):
-    return max(sets)
+    if not sets:
+        return 0
+    return max(sets)
`,
  },
  {
    label: 'OpenAPI in YAML', form: 'openapi', file: 'poolside.openapi.yaml',
    text: `openapi: 3.1.0
info:
  title: Poolside API
  version: 3.0.0
paths:
  /sets:
    get:
      summary: List sets from a training session.
      parameters:
        - {name: session, in: query, required: true, schema: {type: string}}
      responses:
        "200": {description: Sets in swim order}
    post:
      summary: Record a completed set.
      requestBody:
        required: true
        content:
          application/json:
            schema:
              $ref: "#/components/schemas/Set"
      responses:
        "201": {description: Set recorded}
        "409": {description: Watch already sent this set}
components:
  schemas:
    Set:
      type: object
      required: [distance]
      properties:
        distance: {type: integer}
        stroke: {type: string}
`,
  },
  {
    label: 'OpenAPI in JSON', form: 'openapi', file: 'splits.openapi.json',
    text: `{
  "openapi": "3.1.0",
  "info": {"title": "Split times", "version": "1.0.0"},
  "paths": {
    "/sets/{setId}/splits": {
      "parameters": [
        {"name": "setId", "in": "path", "required": true, "schema": {"type": "string"}}
      ],
      "get": {
        "summary": "Read the watch splits for one set.",
        "responses": {
          "200": {"description": "Splits in the order swum"},
          "404": {"description": "Set not found"}
        }
      }
    }
  }
}`,
  },
  {
    label: 'JSON Schema', form: 'json-schema', file: 'session.schema.json',
    text: `{
  "title": "Training session",
  "type": "object",
  "required": ["startedAt", "pool"],
  "properties": {
    "startedAt": {"type": "string", "format": "date-time"},
    "pool": {
      "type": "object",
      "required": ["length"],
      "properties": {
        "length": {"type": "integer"},
        "venue": {"type": "object", "properties": {"name": {"type": "string"}}}
      }
    },
    "notes": {"type": "string"}
  }
}`,
  },
  {
    label: 'TypeScript declarations', form: 'typescript', file: 'training.d.ts',
    text: `export type Stroke = 'backstroke' | 'breaststroke' | 'freestyle';

export interface TrainingSet {
  distance: number;
  stroke: Stroke;
  pace?: {
    perHundred: number;
    source: { deviceId: string; recordedAt: string };
  };
}`,
  },
  {
    label: 'SQL schema', form: 'sql', file: 'training.sql',
    text: `CREATE TABLE sessions (
  id bigint PRIMARY KEY,
  started_at timestamptz NOT NULL
);

CREATE TABLE sets (
  id bigint PRIMARY KEY,
  session_id bigint NOT NULL REFERENCES sessions(id),
  distance_metres integer NOT NULL
);`,
  },
  {
    label: 'Prisma schema', form: 'prisma', file: 'training.prisma',
    text: `model Session {
  id        String   @id
  startedAt DateTime
  sets      Set[]
}

model Set {
  id        String @id
  sessionId String
  session   Session @relation(fields: [sessionId], references: [id])
  distance  Int
}`,
  },
  {
    label: 'DBML', form: 'dbml', file: 'training.dbml',
    text: `Table pools {
  id int [pk]
  length_metres int [not null]
}

Table sessions {
  id int [pk]
  pool_id int
}

Ref: sessions.pool_id > pools.id`,
  },
  {
    label: 'GraphQL schema', form: 'graphql', file: 'training.graphql',
    text: `type Query {
  trainingSession(id: ID!): Session
}

type Session {
  id: ID!
  sets: [TrainingSet!]!
}

type TrainingSet {
  distance: Int!
  stroke: Stroke!
}

enum Stroke {
  FREESTYLE
  BACKSTROKE
}`,
  },
  {
    label: 'Protobuf and gRPC', form: 'protobuf', file: 'watch.proto',
    text: `syntax = "proto3";
package poolside.watch;

message RecordSplit {
  string set_id = 1;
  int32 elapsed_ms = 2;
}

message SplitReceipt {
  bool saved = 1;
}

service WatchSync {
  rpc UploadSplits (stream RecordSplit) returns (SplitReceipt);
}`,
  },
  {
    label: 'AsyncAPI', form: 'asyncapi', file: 'watch.asyncapi.yaml',
    text: `asyncapi: 3.0.0
info:
  title: Watch events
  version: 1.0.0
channels:
  completed:
    address: training.set.completed
    messages:
      SetCompleted:
        $ref: "#/components/messages/SetCompleted"
operations:
  recordSet:
    action: receive
    channel:
      $ref: "#/channels/completed"
components:
  messages:
    SetCompleted:
      payload:
        type: object
`,
  },
  {
    label: 'Incomplete protobuf', form: 'protobuf', file: 'watch.proto',
    text: `message RecordSplit {
  string set_id = 1;
  int32 elapsed_ms = 2;
  string watch_id =`,
  },
  { label: 'Empty schema', form: 'json-schema', file: 'training.schema.json', text: '' },
  {
    label: 'Long names and source', form: 'code', file: 'refresh-device-sync-state-after-a-partial-upload.ts',
    text: `const message = "Set recording was interrupted because the watch and phone disconnected before exchanging the last split.";`,
  },
];

export const asInput = (fixture: Fixture) => ({
  file: fixture.file, bytes: new TextEncoder().encode(fixture.text), firstLine: fixture.firstLine,
});
