-- Diacritic-insensitive, case-insensitive fold for lookup (spec §3: "lukasz" finds "Łukasz").
-- unaccent() is only STABLE; with an explicit dictionary it is safe to wrap as IMMUTABLE for indexes.
CREATE OR REPLACE FUNCTION jkn_fold(text) RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE STRICT
  AS $$ SELECT lower(public.unaccent('public.unaccent'::regdictionary, $1)) $$;--> statement-breakpoint

CREATE INDEX IF NOT EXISTS users_name_trgm ON users USING gin (jkn_fold(first_name || ' ' || last_name) gin_trgm_ops);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS users_email_trgm ON users USING gin (email gin_trgm_ops);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS customer_profiles_company_trgm ON customer_profiles USING gin (jkn_fold(company_name) gin_trgm_ops);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS vehicles_make_model_trgm ON vehicles USING gin (jkn_fold(make || ' ' || model) gin_trgm_ops);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS vehicles_plate_trgm ON vehicles USING gin (plate_normalized gin_trgm_ops);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS vehicles_vin_trgm ON vehicles USING gin (vin gin_trgm_ops);
