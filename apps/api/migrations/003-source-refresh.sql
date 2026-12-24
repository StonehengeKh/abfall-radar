-- Scheduled publication uses the existing observation and publication transaction.
-- Discovery is independent of the calendar and never a source of event authority.
CREATE TABLE ar_source.discovery (
  provider text NOT NULL CHECK (provider <> ''),
  resource text NOT NULL CHECK (resource <> ''),
  generation integer NOT NULL CHECK (generation > 0),
  attempted_at timestamptz NOT NULL,
  due_at timestamptz NOT NULL,
  result jsonb NOT NULL CHECK (jsonb_typeof(result) = 'object'),
  PRIMARY KEY (provider,resource,generation)
);

CREATE TABLE ar_source.refresh_run (
  id uuid NOT NULL,
  phase text NOT NULL CHECK (phase IN ('started','completed')),
  trigger_kind text NOT NULL CHECK (trigger_kind IN ('schedule','manual','local')),
  external_id text NOT NULL,
  recorded_at timestamptz NOT NULL,
  counts jsonb CHECK (jsonb_typeof(counts) = 'object'),
  PRIMARY KEY (id,phase),
  CHECK ((phase = 'completed') = (counts IS NOT NULL))
);
CREATE INDEX refresh_run_recent ON ar_source.refresh_run(recorded_at DESC);
GRANT SELECT ON ar_source.discovery, ar_source.refresh_run TO ar_source_reader, ar_source_writer;
GRANT INSERT ON ar_source.discovery, ar_source.refresh_run TO ar_source_writer;
