.ONESHELL:
SHELL := /bin/bash

.PHONY: help up down restart status ps logs edge-logs pull config \
        db-shell db-apply-schema functions-sync \
        auth-restart rest-restart storage-restart functions-restart \
        kong-restart studio-restart pooler-restart analytics-restart \
        all-restart storage-buckets functions-refresh clear-db-logs

PROJECT_DIR := /home/supabase.salon.kaleva-group.com/supabase-self-hosted
COMPOSE := docker compose -f $(PROJECT_DIR)/docker-compose.yml

help:
	@echo "Supabase self-hosted controls"
	@echo "  make up                - start all services"
	@echo "  make down              - stop all services"
	@echo "  make restart           - restart all services"
	@echo "  make status            - show key service status"
	@echo "  make ps                - list compose services"
	@echo "  make logs SERVICE=x    - tail logs for service (auth, rest, storage, ...)"
	@echo "  make edge-logs         - tail logs for edge functions"
	@echo "  make db-shell          - open psql shell (postgres db)"
	@echo "  make db-apply-schema   - apply schema_only.sql"
	@echo "  make functions-sync    - sync functions into main router workspace"
	@echo "  make functions-refresh - restart edge functions + postgrest"
	@echo "  make clear-db-logs     - truncate log tables in DB"
	@echo "  make storage-buckets   - list buckets via Kong (uses SUPABASE_ANON_KEY)"
	@echo "  make all-restart       - restart core services"

up:
	@cd $(PROJECT_DIR) && $(COMPOSE) up -d

down:
	@cd $(PROJECT_DIR) && $(COMPOSE) down

restart:
	@cd $(PROJECT_DIR) && $(COMPOSE) restart

status:
	@docker ps --format '{{.Names}} {{.Status}}' | rg 'salon-supabase-(db|auth|rest|storage|kong|studio|meta|analytics|pooler|edge-functions|realtime)' || true

ps:
	@cd $(PROJECT_DIR) && $(COMPOSE) ps

logs:
	@if [ -z "$(SERVICE)" ]; then echo "حدد SERVICE=اسم_الخدمة"; exit 1; fi
	@cd $(PROJECT_DIR) && $(COMPOSE) logs -f --tail=200 $(SERVICE)

edge-logs:
	@cd $(PROJECT_DIR) && $(COMPOSE) logs -f --tail=200 functions

db-shell:
	@docker exec -it salon-supabase-db psql -U postgres -d postgres

db-apply-schema:
	@docker exec -i salon-supabase-db psql -U postgres -d postgres < $(PROJECT_DIR)/schema_only.sql

functions-sync:
	@python3 $(PROJECT_DIR)/scripts/functions_sync.py

auth-restart:
	@cd $(PROJECT_DIR) && $(COMPOSE) restart auth

rest-restart:
	@cd $(PROJECT_DIR) && $(COMPOSE) restart rest

storage-restart:
	@cd $(PROJECT_DIR) && $(COMPOSE) up -d storage

functions-restart:
	@cd $(PROJECT_DIR) && $(COMPOSE) restart functions

functions-refresh:
	@cd $(PROJECT_DIR) && $(COMPOSE) restart functions rest

kong-restart:
	@cd $(PROJECT_DIR) && $(COMPOSE) up -d kong

studio-restart:
	@cd $(PROJECT_DIR) && $(COMPOSE) up -d studio

pooler-restart:
	@cd $(PROJECT_DIR) && $(COMPOSE) restart supavisor

analytics-restart:
	@cd $(PROJECT_DIR) && $(COMPOSE) restart analytics

all-restart:
	@cd $(PROJECT_DIR) && $(COMPOSE) up -d kong rest storage auth studio functions analytics supavisor

storage-buckets:
	@SUPABASE_ANON_KEY=$$(rg -n "^SUPABASE_ANON_KEY=" $(PROJECT_DIR)/.env | sed 's/^SUPABASE_ANON_KEY=//'); \
	curl -s -H "apikey: $$SUPABASE_ANON_KEY" -H "Authorization: Bearer $$SUPABASE_ANON_KEY" http://127.0.0.1:2121/storage/v1/bucket

clear-db-logs:
	@docker exec -T salon-supabase-db psql -U postgres -d postgres -c "TRUNCATE TABLE public.ai_public_logs, public.ai_audit_logs, public.message_logs, public.notification_dispatch_log, auth.audit_log_entries RESTART IDENTITY;"
