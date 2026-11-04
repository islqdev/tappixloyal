package main

import (
	"context"
	"crypto/tls"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/redis/go-redis/v9"
	"github.com/tappix/platform/apps/api/internal/httpapi"
)

func main() {
	configureLogging()
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()
	if err := validateEnvironment(os.Getenv); err != nil {
		slog.Error("production configuration invalid", "error", err)
		os.Exit(1)
	}

	dbConfig, err := databasePoolConfig(env("DATABASE_URL", "postgres://tappix:tappix_local@localhost:5432/tappix?sslmode=disable"))
	if err != nil {
		slog.Error("database configuration invalid")
		os.Exit(1)
	}
	db, err := pgxpool.NewWithConfig(ctx, dbConfig)
	if err != nil {
		slog.Error("database pool initialization failed")
		os.Exit(1)
	}
	defer db.Close()
	if err = db.Ping(ctx); err != nil {
		slog.Error("database unavailable")
		os.Exit(1)
	}
	if strings.EqualFold(os.Getenv("APP_ENV"), "production") {
		if err := validateDatabaseRole(ctx, db); err != nil {
			slog.Error("database runtime role rejected", "error", err)
			os.Exit(1)
		}
	}
	redisClient := redis.NewClient(redisOptions(os.Getenv))
	defer redisClient.Close()
	if err = redisClient.Ping(ctx).Err(); err != nil {
		slog.Error("redis unavailable", "error", err)
		os.Exit(1)
	}
	server := newHTTPServer(env("HTTP_ADDR", ":8080"), httpapi.New(db, redisClient, env("JWT_SECRET", "local-dev-secret-change-me")))
	go func() {
		slog.Info("tappix api started", "addr", server.Addr)
		if err := server.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			slog.Error("server stopped", "error", err)
			stop()
		}
	}()
	go startWorkersWhenSchemaReady(ctx, db, env("JWT_SECRET", "local-dev-secret-change-me"))
	go httpapi.StartTelegramPoller(ctx, db, redisClient)
	resetWorkerDone := make(chan struct{})
	go func() {
		defer close(resetWorkerDone)
		httpapi.StartPasswordResetWorker(ctx, db, redisClient, env("JWT_SECRET", "local-dev-secret-change-me"))
	}()
	<-ctx.Done()
	shutdown, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	_ = server.Shutdown(shutdown)
	select {
	case <-resetWorkerDone:
	case <-shutdown.Done():
	}
}

func redisOptions(getenv func(string) string) *redis.Options {
	addr := getenv("REDIS_ADDR")
	if addr == "" {
		addr = "localhost:6379"
	}
	options := &redis.Options{Addr: addr, Password: getenv("REDIS_PASSWORD"), PoolSize: 20,
		DialTimeout: 3 * time.Second, ReadTimeout: 2 * time.Second, WriteTimeout: 2 * time.Second,
		PoolTimeout: 2 * time.Second, MaxRetries: 1}
	if strings.EqualFold(getenv("REDIS_TLS"), "true") {
		options.TLSConfig = &tls.Config{MinVersion: tls.VersionTLS12}
	}
	return options
}

func validateDatabaseRole(ctx context.Context, db *pgxpool.Pool) error {
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	var unsafe bool
	err := db.QueryRow(ctx, `WITH reachable AS (
		SELECT oid,rolname FROM pg_roles WHERE rolname IN(current_user,session_user)
		OR pg_has_role(current_user,oid,'MEMBER') OR pg_has_role(session_user,oid,'MEMBER')
	) SELECT NOT (SELECT rolbypassrls FROM pg_roles WHERE rolname=current_user) OR EXISTS (
		SELECT 1 FROM pg_roles WHERE (rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication
		OR rolname IN ('pg_read_server_files','pg_write_server_files','pg_execute_server_program','pg_signal_backend','pg_checkpoint'))
		AND (rolname IN (current_user,session_user) OR pg_has_role(current_user, oid, 'MEMBER') OR pg_has_role(session_user,oid,'MEMBER'))
	) OR EXISTS (SELECT 1 FROM reachable r WHERE has_database_privilege(r.oid,current_database(),'CREATE'))
	OR EXISTS (SELECT 1 FROM pg_namespace n CROSS JOIN reachable r
		WHERE n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'
		AND (has_schema_privilege(r.oid,n.oid,'CREATE') OR n.nspowner=r.oid))
	OR EXISTS (
		SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
		WHERE n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'
		AND (pg_has_role(current_user,c.relowner,'MEMBER') OR pg_has_role(session_user,c.relowner,'MEMBER'))
	)`).Scan(&unsafe)
	if err != nil {
		return fmt.Errorf("cannot verify database runtime privileges")
	}
	if unsafe {
		return fmt.Errorf("use a restricted BYPASSRLS service role with no ownership, DDL or administrative privileges; application SQL enforces tenant isolation")
	}
	return nil
}

func newHTTPServer(addr string, handler http.Handler) *http.Server {
	return &http.Server{Addr: addr, Handler: handler, ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout: 30 * time.Second, WriteTimeout: 60 * time.Second, IdleTimeout: 60 * time.Second,
		MaxHeaderBytes: 32 << 10}
}

func databasePoolConfig(dsn string) (*pgxpool.Config, error) {
	config, err := pgxpool.ParseConfig(dsn)
	if err != nil {
		return nil, err
	}
	config.MaxConns = 20
	config.MinConns = 0
	config.MaxConnLifetime = time.Hour
	config.MaxConnIdleTime = 5 * time.Minute
	config.ConnConfig.ConnectTimeout = 5 * time.Second
	config.ConnConfig.RuntimeParams["statement_timeout"] = "30000"
	config.ConnConfig.RuntimeParams["lock_timeout"] = "5000"
	config.ConnConfig.RuntimeParams["idle_in_transaction_session_timeout"] = "30000"
	return config, nil
}

func configureLogging() {
	level := slog.LevelInfo
	switch strings.ToLower(strings.TrimSpace(os.Getenv("LOG_LEVEL"))) {
	case "warn", "warning":
		level = slog.LevelWarn
	case "error":
		level = slog.LevelError
	case "debug":
		if !strings.EqualFold(os.Getenv("APP_ENV"), "production") {
			level = slog.LevelDebug
		}
	}
	options := &slog.HandlerOptions{Level: level}
	if strings.EqualFold(os.Getenv("APP_ENV"), "production") {
		slog.SetDefault(slog.New(slog.NewJSONHandler(os.Stdout, options)))
		return
	}
	slog.SetDefault(slog.New(slog.NewTextHandler(os.Stdout, options)))
}

func validateEnvironment(getenv func(string) string) error {
	switch strings.ToLower(getenv("APP_ENV")) {
	case "", "development", "test":
		return nil
	case "production":
	default:
		return fmt.Errorf("APP_ENV must be production, development or test")
	}
	required := []string{"DATABASE_URL", "REDIS_ADDR", "REDIS_PASSWORD", "JWT_SECRET", "INTEGRATION_ENCRYPTION_KEY", "APP_URL", "WEB_ORIGIN", "METRICS_TOKEN", "RELEASE_SHA"}
	missing := []string{}
	for _, key := range required {
		if strings.TrimSpace(getenv(key)) == "" {
			missing = append(missing, key)
		}
	}
	if len(missing) > 0 {
		return fmt.Errorf("missing required production variables: %s", strings.Join(missing, ", "))
	}
	for _, key := range []string{"DATABASE_URL", "REDIS_PASSWORD", "JWT_SECRET", "INTEGRATION_ENCRYPTION_KEY", "SMTP_PASSWORD"} {
		value := strings.ToLower(getenv(key))
		if strings.Contains(value, "admin2026!") || strings.Contains(value, "tappix2026!") || strings.Contains(value, "docmed2026!") {
			return fmt.Errorf("%s contains a demo credential", key)
		}
	}
	if !strings.EqualFold(getenv("OTP_DEV_MODE"), "false") {
		return fmt.Errorf("OTP_DEV_MODE must be false in production")
	}
	if value := getenv("TAPPIX_SEED_DEMO"); value != "" && value != "0" {
		return fmt.Errorf("TAPPIX_SEED_DEMO must not be enabled in production")
	}
	if err := requireCompleteGroup(getenv, "SMTP", []string{"SMTP_HOST", "SMTP_FROM", "SMTP_USERNAME", "SMTP_PASSWORD"}); err != nil {
		return err
	}
	if strings.TrimSpace(getenv("SMTP_HOST")) != "" && !strings.EqualFold(getenv("SMTP_TLS"), "true") {
		return fmt.Errorf("SMTP_TLS must be true when SMTP is configured in production")
	}
	if err := requireCompleteGroup(getenv, "WhatsApp", []string{"WHATSAPP_ACCESS_TOKEN", "WHATSAPP_PHONE_NUMBER_ID", "WHATSAPP_APP_SECRET", "WHATSAPP_VERIFY_TOKEN"}); err != nil {
		return err
	}
	secret := getenv("JWT_SECRET")
	lower := strings.ToLower(secret)
	if len(secret) < 32 || strings.Contains(lower, "change") || strings.Contains(lower, "secret") || strings.Contains(lower, "development") {
		return fmt.Errorf("JWT_SECRET must be a strong unique value of at least 32 characters")
	}
	database := strings.ToLower(getenv("DATABASE_URL"))
	if strings.Contains(database, "tappix_local") || strings.Contains(database, "changeme") || strings.Contains(database, "password") {
		return fmt.Errorf("DATABASE_URL contains an unsafe production credential")
	}
	dsn, err := url.Parse(getenv("DATABASE_URL"))
	if err != nil || (dsn.Scheme != "postgres" && dsn.Scheme != "postgresql") || dsn.Hostname() == "" {
		return fmt.Errorf("DATABASE_URL must be a valid PostgreSQL URL")
	}
	query, err := url.ParseQuery(dsn.RawQuery)
	if err != nil || len(query["sslmode"]) != 1 || query.Get("sslmode") != "verify-full" {
		return fmt.Errorf("DATABASE_URL must use sslmode=verify-full in production")
	}
	if !strings.EqualFold(getenv("REDIS_TLS"), "true") {
		return fmt.Errorf("REDIS_TLS must be true in production")
	}
	appURL := strings.ToLower(getenv("APP_URL"))
	if !strings.HasPrefix(appURL, "https://") {
		return fmt.Errorf("APP_URL must use HTTPS in production")
	}
	if strings.TrimSuffix(strings.ToLower(getenv("WEB_ORIGIN")), "/") != strings.TrimSuffix(appURL, "/") {
		return fmt.Errorf("WEB_ORIGIN must match APP_URL in the same-origin production topology")
	}
	return nil
}

func requireCompleteGroup(getenv func(string) string, name string, keys []string) error {
	configured := false
	missing := []string{}
	for _, key := range keys {
		if strings.TrimSpace(getenv(key)) == "" {
			missing = append(missing, key)
		} else {
			configured = true
		}
	}
	if configured && len(missing) > 0 {
		return fmt.Errorf("%s configuration is incomplete; missing: %s", name, strings.Join(missing, ", "))
	}
	return nil
}

func startWorkersWhenSchemaReady(ctx context.Context, db *pgxpool.Pool, secret string) {
	ticker := time.NewTicker(2 * time.Second)
	defer ticker.Stop()
	for {
		var ready bool
		err := db.QueryRow(ctx, `SELECT to_regclass('public.integration_jobs') IS NOT NULL
			AND to_regclass('public.campaign_automations') IS NOT NULL
			AND to_regclass('public.analytics_daily_facts') IS NOT NULL
			AND to_regclass('public.reward_transactions') IS NOT NULL`).Scan(&ready)
		if err == nil && ready {
			httpapi.StartAutomation(ctx, db)
			httpapi.StartCampaignDeliveryWorker(ctx, db)
			httpapi.StartIntegrationWorkers(ctx, db, secret)
			httpapi.StartAnalyticsProjectionWorker(ctx, db)
			httpapi.StartReportWorker(ctx, db, secret)
			httpapi.StartRewardExpiryWorker(ctx, db)
			httpapi.StartBonusExpiryWorker(ctx, db)
			go httpapi.StartSubscriptionLifecycleWorker(ctx, db)
			httpapi.MarkWorkersReady()
			slog.Info("background workers started after schema became ready")
			return
		}
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

func env(key, fallback string) string {
	if value := os.Getenv(key); value != "" {
		return value
	}
	return fallback
}
