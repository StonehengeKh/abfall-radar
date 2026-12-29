-- The activation and its first observation commit together. Existing observations
-- remain immutable and are readable before the first reviewed activation.
CREATE TABLE ar_source.declaration (
  provider text NOT NULL,
  scope text NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  generation integer NOT NULL,
  fingerprint text NOT NULL CHECK (fingerprint ~ '^[0-9a-f]{64}$'),
  definition jsonb NOT NULL CHECK (jsonb_typeof(definition) = 'object'
    AND definition ? 'kind' AND definition->>'kind' IS NOT NULL
    AND definition->>'kind' = CASE WHEN scope = 'household' THEN 'household' ELSE 'calendar' END),
  reason text NOT NULL CHECK (reason = 'declaration'),
  PRIMARY KEY (provider, scope, revision),
  UNIQUE (provider, scope, generation),
  FOREIGN KEY (provider, scope, generation) REFERENCES ar_source.observation
);
GRANT SELECT ON ar_source.declaration TO ar_source_reader, ar_source_writer;
GRANT INSERT ON ar_source.declaration TO ar_source_writer;
