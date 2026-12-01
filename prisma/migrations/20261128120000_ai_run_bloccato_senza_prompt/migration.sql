-- A request can be blocked before a prompt has been selected.
ALTER TABLE "ai_run" ALTER COLUMN "prompt_template_id" DROP NOT NULL;
