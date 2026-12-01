-- AI Layer (Fasi 0–1): Fondamenta, Policy di instradamento, AiRun, AiApproval e Grant.
-- Spec v2.3 §AI Layer · 26 ottobre 2026

CREATE TABLE "prompt_template" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT,
    "task_type" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "status" TEXT NOT NULL,
    "system_prompt" TEXT NOT NULL,
    "user_prompt_template" TEXT NOT NULL,
    "output_schema" JSONB,
    "max_sensitivity" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by_id" TEXT NOT NULL,

    CONSTRAINT "prompt_template_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "prompt_template_tenant_id_task_type_version_key" ON "prompt_template"("tenant_id", "task_type", "version");
CREATE UNIQUE INDEX "prompt_template_system_task_type_version_key" ON "prompt_template"("task_type", "version") WHERE "tenant_id" IS NULL;
CREATE INDEX "prompt_template_tenant_id_task_type_status_idx" ON "prompt_template"("tenant_id", "task_type", "status");

CREATE TABLE "ai_run" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "project_id" TEXT,
    "task_type" TEXT NOT NULL,
    "prompt_template_id" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "model_name" TEXT NOT NULL,
    "sensitivity" TEXT NOT NULL,
    "pseudonymized" BOOLEAN NOT NULL DEFAULT false,
    "input_ref" JSONB NOT NULL,
    "input_hash" TEXT NOT NULL,
    "output" TEXT,
    "sources" JSONB,
    "status" TEXT NOT NULL,
    "blocked_reason" TEXT,
    "tokens_in" INTEGER,
    "tokens_out" INTEGER,
    "requested_by_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finished_at" TIMESTAMP(3),

    CONSTRAINT "ai_run_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "ai_run_tenant_id_project_id_created_at_idx" ON "ai_run"("tenant_id", "project_id", "created_at");
CREATE INDEX "ai_run_status_idx" ON "ai_run"("status");

CREATE TABLE "ai_approval" (
    "id" TEXT NOT NULL,
    "ai_run_id" TEXT NOT NULL,
    "decided_by_id" TEXT NOT NULL,
    "decision" TEXT NOT NULL,
    "final_text" TEXT,
    "comment" TEXT,
    "decided_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ai_approval_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ai_approval_ai_run_id_key" ON "ai_approval"("ai_run_id");

CREATE TABLE "ai_routing_policy" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "task_type" TEXT NOT NULL,
    "allowed_providers" JSONB NOT NULL,
    "max_sensitivity" TEXT NOT NULL,
    "require_approval" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "ai_routing_policy_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ai_routing_policy_tenant_id_task_type_key" ON "ai_routing_policy"("tenant_id", "task_type");

CREATE TABLE "ai_approver_grant" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "task_type" TEXT,
    "granted_by_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ai_approver_grant_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ai_approver_grant_tenant_id_user_id_task_type_key" ON "ai_approver_grant"("tenant_id", "user_id", "task_type");
CREATE INDEX "ai_approver_grant_tenant_id_user_id_idx" ON "ai_approver_grant"("tenant_id", "user_id");

-- Foreign Keys
ALTER TABLE "prompt_template"
  ADD CONSTRAINT "prompt_template_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ai_run"
  ADD CONSTRAINT "ai_run_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ai_run"
  ADD CONSTRAINT "ai_run_project_id_fkey"
  FOREIGN KEY ("project_id") REFERENCES "progetto"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "ai_run"
  ADD CONSTRAINT "ai_run_prompt_template_id_fkey"
  FOREIGN KEY ("prompt_template_id") REFERENCES "prompt_template"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "ai_approval"
  ADD CONSTRAINT "ai_approval_ai_run_id_fkey"
  FOREIGN KEY ("ai_run_id") REFERENCES "ai_run"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ai_routing_policy"
  ADD CONSTRAINT "ai_routing_policy_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ai_approver_grant"
  ADD CONSTRAINT "ai_approver_grant_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ai_approver_grant"
  ADD CONSTRAINT "ai_approver_grant_user_id_fkey"
  FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- RLS: Isolamento per tenant
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'bluman_app')
     AND EXISTS (
       SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
       WHERE n.nspname = 'public' AND p.proname = 'app_tenant_corrente'
     ) THEN
    -- prompt_template
    EXECUTE 'ALTER TABLE public.prompt_template ENABLE ROW LEVEL SECURITY';
    EXECUTE 'ALTER TABLE public.prompt_template FORCE ROW LEVEL SECURITY';
    EXECUTE 'CREATE POLICY isolamento_tenant ON public.prompt_template FOR ALL TO bluman_app USING (tenant_id IS NULL OR tenant_id = public.app_tenant_corrente()) WITH CHECK (tenant_id = public.app_tenant_corrente())';

    -- ai_run
    EXECUTE 'ALTER TABLE public.ai_run ENABLE ROW LEVEL SECURITY';
    EXECUTE 'ALTER TABLE public.ai_run FORCE ROW LEVEL SECURITY';
    EXECUTE 'CREATE POLICY isolamento_tenant ON public.ai_run FOR ALL TO bluman_app USING (tenant_id = public.app_tenant_corrente()) WITH CHECK (tenant_id = public.app_tenant_corrente())';

    -- ai_approval
    EXECUTE 'ALTER TABLE public.ai_approval ENABLE ROW LEVEL SECURITY';
    EXECUTE 'ALTER TABLE public.ai_approval FORCE ROW LEVEL SECURITY';
    EXECUTE 'CREATE POLICY isolamento_tenant ON public.ai_approval FOR ALL TO bluman_app USING (EXISTS (SELECT 1 FROM public.ai_run r WHERE r.id = ai_approval.ai_run_id AND r.tenant_id = public.app_tenant_corrente())) WITH CHECK (EXISTS (SELECT 1 FROM public.ai_run r WHERE r.id = ai_approval.ai_run_id AND r.tenant_id = public.app_tenant_corrente()))';

    -- ai_routing_policy
    EXECUTE 'ALTER TABLE public.ai_routing_policy ENABLE ROW LEVEL SECURITY';
    EXECUTE 'ALTER TABLE public.ai_routing_policy FORCE ROW LEVEL SECURITY';
    EXECUTE 'CREATE POLICY isolamento_tenant ON public.ai_routing_policy FOR ALL TO bluman_app USING (tenant_id = public.app_tenant_corrente()) WITH CHECK (tenant_id = public.app_tenant_corrente())';

    -- ai_approver_grant
    EXECUTE 'ALTER TABLE public.ai_approver_grant ENABLE ROW LEVEL SECURITY';
    EXECUTE 'ALTER TABLE public.ai_approver_grant FORCE ROW LEVEL SECURITY';
    EXECUTE 'CREATE POLICY isolamento_tenant ON public.ai_approver_grant FOR ALL TO bluman_app USING (tenant_id = public.app_tenant_corrente()) WITH CHECK (tenant_id = public.app_tenant_corrente())';
  END IF;
END
$$;
