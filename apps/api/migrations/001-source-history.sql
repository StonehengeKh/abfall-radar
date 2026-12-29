-- Owned by the migration role. The two grant targets are provisioned separately.
CREATE SCHEMA ar_source;
REVOKE ALL ON SCHEMA ar_source FROM PUBLIC;
CREATE TABLE ar_source.migration (
  version integer PRIMARY KEY CHECK (version > 0),
  checksum text NOT NULL CHECK (checksum ~ '^[0-9a-f]{64}$'),
  installed_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

-- One immutable aggregate per semantic change. An area spans all its editions.
-- A provider's household documents form their own aggregate.
CREATE TABLE ar_source.publication (
  provider text NOT NULL CHECK (provider <> ''),
  scope text NOT NULL CHECK (scope = 'household' OR scope ~ '^area:.+$'),
  version integer NOT NULL CHECK (version > 0),
  accepted_at timestamptz NOT NULL,
  fingerprint text NOT NULL CHECK (fingerprint ~ '^[0-9a-f]{64}$'),
  state jsonb NOT NULL CHECK (jsonb_typeof(state) = 'object'
    AND state ? 'kind' AND state->>'kind' IS NOT NULL
    AND state->>'kind' = CASE WHEN scope = 'household' THEN 'household' ELSE 'calendar' END),
  changes jsonb NOT NULL CHECK (jsonb_typeof(changes) = 'array'),
  PRIMARY KEY (provider, scope, version)
);

-- A generation advances even if a check fails or the accepted bytes are unchanged.
CREATE TABLE ar_source.observation (
  provider text NOT NULL CHECK (provider <> ''),
  scope text NOT NULL CHECK (scope = 'household' OR scope ~ '^area:.+$'),
  generation integer NOT NULL CHECK (generation > 0),
  version integer CHECK (version BETWEEN 1 AND generation),
  attempted_at timestamptz NOT NULL,
  completed_at timestamptz NOT NULL CHECK (completed_at >= attempted_at),
  due_at timestamptz NOT NULL,
  outcome text NOT NULL CHECK (outcome IN ('published','unchanged','failed','review')),
  resources jsonb NOT NULL CHECK (jsonb_typeof(resources) = 'array' AND jsonb_array_length(resources) > 0),
  PRIMARY KEY (provider, scope, generation),
  FOREIGN KEY (provider, scope, version) REFERENCES ar_source.publication,
  CHECK (version IS NOT NULL OR outcome IN ('failed','review'))
);
CREATE INDEX observation_publication ON ar_source.observation (provider, scope, version);

GRANT USAGE ON SCHEMA ar_source TO ar_source_reader, ar_source_writer;
GRANT SELECT ON ALL TABLES IN SCHEMA ar_source TO ar_source_reader, ar_source_writer;
GRANT INSERT ON ar_source.publication, ar_source.observation TO ar_source_writer;
