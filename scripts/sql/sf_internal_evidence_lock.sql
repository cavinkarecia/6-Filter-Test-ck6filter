-- Locked internal research store (evidence + catalogue).
-- App role: SELECT only. Writes only via seed role + seed GUC.
-- Applied by lib/internalEvidence.js ensureInternalEvidenceSchema / seed script.

CREATE TABLE IF NOT EXISTS sf_internal_evidence (
  evidence_id TEXT PRIMARY KEY,
  source_file TEXT NOT NULL DEFAULT '',
  source_sheet TEXT NOT NULL DEFAULT '',
  source_row TEXT NOT NULL DEFAULT '',
  study_group TEXT NOT NULL DEFAULT '',
  study_name TEXT NOT NULL DEFAULT '',
  brand TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT '',
  year TEXT NOT NULL DEFAULT '',
  study_type TEXT NOT NULL DEFAULT '',
  method TEXT NOT NULL DEFAULT '',
  target_consumer_and_benchmark_brands TEXT NOT NULL DEFAULT '',
  recruitment TEXT NOT NULL DEFAULT '',
  panel_type TEXT NOT NULL DEFAULT '',
  centres TEXT NOT NULL DEFAULT '',
  sample_size TEXT NOT NULL DEFAULT '',
  purchase_intent_pi TEXT NOT NULL DEFAULT '',
  apd TEXT NOT NULL DEFAULT '',
  test_score_10pt TEXT NOT NULL DEFAULT '',
  competitor_score_10pt TEXT NOT NULL DEFAULT '',
  test_score_100pt TEXT NOT NULL DEFAULT '',
  competitor_score_100pt TEXT NOT NULL DEFAULT '',
  repurchase TEXT NOT NULL DEFAULT '',
  top_box TEXT NOT NULL DEFAULT '',
  top_two_box TEXT NOT NULL DEFAULT '',
  mean_liking TEXT NOT NULL DEFAULT '',
  will_buy TEXT NOT NULL DEFAULT '',
  may_or_may_not TEXT NOT NULL DEFAULT '',
  will_not_buy TEXT NOT NULL DEFAULT '',
  scale_note TEXT NOT NULL DEFAULT '',
  category_derived TEXT NOT NULL DEFAULT '',
  division_derived TEXT NOT NULL DEFAULT '',
  derived_note TEXT NOT NULL DEFAULT '',
  loaded_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS sf_internal_catalogue (
  catalogue_id TEXT PRIMARY KEY,
  researcher_sheet TEXT NOT NULL DEFAULT '',
  source_file TEXT NOT NULL DEFAULT '',
  source_row TEXT NOT NULL DEFAULT '',
  period TEXT NOT NULL DEFAULT '',
  study_name TEXT NOT NULL DEFAULT '',
  division TEXT NOT NULL DEFAULT '',
  brand TEXT NOT NULL DEFAULT '',
  study_type TEXT NOT NULL DEFAULT '',
  report_file TEXT NOT NULL DEFAULT '',
  has_result_figures TEXT NOT NULL DEFAULT '',
  loaded_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS sf_internal_evidence_version (
  version INTEGER PRIMARY KEY,
  seed_file TEXT NOT NULL,
  sha256 TEXT NOT NULL DEFAULT '',
  row_count INTEGER NOT NULL,
  loaded_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  loaded_by TEXT NOT NULL DEFAULT 'seed-script'
);

CREATE INDEX IF NOT EXISTS sf_internal_evidence_cat_idx ON sf_internal_evidence (lower(category_derived));
CREATE INDEX IF NOT EXISTS sf_internal_evidence_name_idx ON sf_internal_evidence (lower(study_name));
CREATE INDEX IF NOT EXISTS sf_internal_catalogue_name_idx ON sf_internal_catalogue (lower(study_name));
CREATE INDEX IF NOT EXISTS sf_internal_catalogue_brand_idx ON sf_internal_catalogue (lower(brand));

-- Seed gate: INSERT allowed only when app.internal_evidence_seed = 'on'.
-- UPDATE / DELETE / TRUNCATE always refused (even during seed — never edit in place).
CREATE OR REPLACE FUNCTION sf_internal_research_block_mutate() RETURNS trigger AS $f$
BEGIN
  IF TG_OP = 'UPDATE' OR TG_OP = 'DELETE' THEN
    RAISE EXCEPTION '% is locked: rows cannot be updated or deleted. Ship a new reviewed seed file.', TG_TABLE_NAME;
  END IF;
  IF TG_OP = 'INSERT' AND current_setting('app.internal_evidence_seed', true) IS DISTINCT FROM 'on' THEN
    RAISE EXCEPTION '% is locked: INSERT only via seed script (migration role + seed gate).', TG_TABLE_NAME;
  END IF;
  RETURN NEW;
END;
$f$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION sf_internal_research_block_truncate() RETURNS event_trigger AS $f$
DECLARE
  obj record;
BEGIN
  FOR obj IN SELECT * FROM pg_event_trigger_ddl_commands() LOOP
    IF obj.object_identity ~* 'sf_internal_(evidence|catalogue|evidence_version)' THEN
      RAISE EXCEPTION 'sf_internal_* tables cannot be truncated or dropped by DDL from the app.';
    END IF;
  END LOOP;
END;
$f$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION sf_internal_block_truncate_stmt() RETURNS trigger AS $f$
BEGIN
  RAISE EXCEPTION '% cannot be truncated.', TG_TABLE_NAME;
END;
$f$ LANGUAGE plpgsql;

DO $do$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['sf_internal_evidence','sf_internal_catalogue','sf_internal_evidence_version']
  LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS %I_no_upd ON %I', t, t);
    EXECUTE format('DROP TRIGGER IF EXISTS %I_no_del ON %I', t, t);
    EXECUTE format('DROP TRIGGER IF EXISTS %I_ins_gate ON %I', t, t);
    EXECUTE format('DROP TRIGGER IF EXISTS %I_no_truncate ON %I', t, t);
    EXECUTE format(
      'CREATE TRIGGER %I_no_upd BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION sf_internal_research_block_mutate()',
      t, t
    );
    EXECUTE format(
      'CREATE TRIGGER %I_no_del BEFORE DELETE ON %I FOR EACH ROW EXECUTE FUNCTION sf_internal_research_block_mutate()',
      t, t
    );
    EXECUTE format(
      'CREATE TRIGGER %I_ins_gate BEFORE INSERT ON %I FOR EACH ROW EXECUTE FUNCTION sf_internal_research_block_mutate()',
      t, t
    );
    EXECUTE format(
      'CREATE TRIGGER %I_no_truncate BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION sf_internal_block_truncate_stmt()',
      t, t
    );
  END LOOP;
END
$do$;

-- App role: SELECT only. Seed role owns write path.
DO $do$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sf_internal_seed') THEN
    CREATE ROLE sf_internal_seed NOLOGIN;
  END IF;
EXCEPTION WHEN insufficient_privilege THEN
  RAISE NOTICE 'Could not create sf_internal_seed role (continuing; triggers still lock writes).';
END
$do$;

DO $do$
BEGIN
  -- Table owner keeps rights; PUBLIC and typical app aliases lose writes.
  REVOKE ALL ON TABLE sf_internal_evidence, sf_internal_catalogue, sf_internal_evidence_version FROM PUBLIC;
  GRANT SELECT ON TABLE sf_internal_evidence, sf_internal_catalogue, sf_internal_evidence_version TO PUBLIC;
  GRANT sf_internal_seed TO CURRENT_USER;
  ALTER TABLE sf_internal_evidence OWNER TO sf_internal_seed;
  ALTER TABLE sf_internal_catalogue OWNER TO sf_internal_seed;
  ALTER TABLE sf_internal_evidence_version OWNER TO sf_internal_seed;
  -- CURRENT_USER (app) retains SELECT via PUBLIC; writes require SET ROLE sf_internal_seed + seed GUC.
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'REVOKE/OWNER step skipped: %', SQLERRM;
END
$do$;
