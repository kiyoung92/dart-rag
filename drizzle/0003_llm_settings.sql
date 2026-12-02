CREATE TABLE "llm_provider_config" (
	"provider" text PRIMARY KEY NOT NULL,
	"model" text,
	"revision" integer DEFAULT 0 NOT NULL,
	"api_key_ciphertext" "bytea",
	"api_key_iv" "bytea",
	"api_key_tag" "bytea",
	"api_key_version" smallint,
	"api_key_key_id" text,
	"api_key_last4" text,
	"api_key_updated_at" timestamp with time zone,
	"last_test_job_id" bigint,
	"last_test_ok" boolean,
	"last_test_error_code" text,
	"last_test_http_status" integer,
	"last_test_latency_ms" integer,
	"last_test_model" text,
	"last_test_key_source" text,
	"last_test_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "llm_provider_config_provider_chk" CHECK ("llm_provider_config"."provider" in ('ollama', 'anthropic', 'openai')),
	CONSTRAINT "llm_provider_config_model_len_chk" CHECK ("llm_provider_config"."model" is null or char_length("llm_provider_config"."model") between 1 and 200),
	CONSTRAINT "llm_provider_config_revision_chk" CHECK ("llm_provider_config"."revision" >= 0),
	CONSTRAINT "llm_provider_config_api_key_all_or_none_chk" CHECK (num_nulls("llm_provider_config"."api_key_ciphertext", "llm_provider_config"."api_key_iv", "llm_provider_config"."api_key_tag", "llm_provider_config"."api_key_version", "llm_provider_config"."api_key_key_id", "llm_provider_config"."api_key_last4", "llm_provider_config"."api_key_updated_at") in (0, 7)),
	CONSTRAINT "llm_provider_config_api_key_shape_chk" CHECK ("llm_provider_config"."api_key_ciphertext" is null or (octet_length("llm_provider_config"."api_key_iv") = 12 and octet_length("llm_provider_config"."api_key_tag") = 16 and octet_length("llm_provider_config"."api_key_ciphertext") between 20 and 512 and "llm_provider_config"."api_key_version" = 1 and "llm_provider_config"."api_key_key_id" ~ '^[0-9a-f]{16}$' and char_length("llm_provider_config"."api_key_last4") = 4)),
	CONSTRAINT "llm_provider_config_ollama_no_key_chk" CHECK ("llm_provider_config"."provider" <> 'ollama' or "llm_provider_config"."api_key_ciphertext" is null),
	CONSTRAINT "llm_provider_config_test_all_or_none_chk" CHECK (num_nulls("llm_provider_config"."last_test_job_id", "llm_provider_config"."last_test_ok", "llm_provider_config"."last_test_at") in (0, 3)),
	CONSTRAINT "llm_provider_config_test_key_source_chk" CHECK ("llm_provider_config"."last_test_key_source" is null or "llm_provider_config"."last_test_key_source" in ('db', 'env')),
	CONSTRAINT "llm_provider_config_test_latency_chk" CHECK ("llm_provider_config"."last_test_latency_ms" is null or "llm_provider_config"."last_test_latency_ms" >= 0)
);
--> statement-breakpoint
CREATE TABLE "llm_settings" (
	"id" smallint PRIMARY KEY DEFAULT 1 NOT NULL,
	"active_provider" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "llm_settings_singleton_chk" CHECK ("llm_settings"."id" = 1),
	CONSTRAINT "llm_settings_active_provider_chk" CHECK ("llm_settings"."active_provider" in ('none', 'ollama', 'anthropic', 'openai'))
);
