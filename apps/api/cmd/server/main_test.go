package main

import (
	"net/http"
	"strings"
	"testing"
	"time"
)

func TestServerAndDatabaseResourceBounds(t *testing.T) {
	server := newHTTPServer(":8080", http.NewServeMux())
	if server.ReadTimeout != 30*time.Second || server.WriteTimeout != 60*time.Second || server.IdleTimeout != 60*time.Second || server.MaxHeaderBytes != 32<<10 {
		t.Fatal("HTTP resource bounds missing")
	}
	config, err := databasePoolConfig("postgres://test@localhost/test?pool_max_conns=1000&statement_timeout=0")
	if err != nil {
		t.Fatal(err)
	}
	if config.MaxConns != 20 || config.ConnConfig.ConnectTimeout != 5*time.Second || config.ConnConfig.RuntimeParams["statement_timeout"] != "30000" || config.ConnConfig.RuntimeParams["lock_timeout"] != "5000" || config.ConnConfig.RuntimeParams["idle_in_transaction_session_timeout"] != "30000" {
		t.Fatal("database resource bounds bypassed by DSN")
	}
}

// A configuration that is safe to run in production. Each guard test starts
// from this and spoils exactly one value, so a failure names the guard that
// stopped caring.
func productionDefaults() map[string]string {
	return map[string]string{
		"APP_ENV":                    "production",
		"DATABASE_URL":               "postgres://tappix:7gK9pL2vR4xN6mQ8@db:5432/tappix?sslmode=verify-full",
		"REDIS_TLS":                  "true",
		"JWT_SECRET":                 "d1f4a7b0c3e6h9k2m5p8s1v4y7B0E3H6",
		"INTEGRATION_ENCRYPTION_KEY": "a7c4e1f8b5d2g9h6k3m0p7s4v1y8B5E2",
		"REDIS_ADDR":                 "redis.internal:6379",
		"REDIS_PASSWORD":             "7uV4mX9qK2pL8sN5",
		"APP_URL":                    "https://app.tappix.kz",
		"WEB_ORIGIN":                 "https://app.tappix.kz",
		"SMTP_HOST":                  "smtp.example.com",
		"SMTP_FROM":                  "Tappix <noreply@tappix.kz>",
		"SMTP_USERNAME":              "tappix",
		"SMTP_PASSWORD":              "strong-password",
		"SMTP_TLS":                   "true",
		"WHATSAPP_ACCESS_TOKEN":      "token",
		"WHATSAPP_PHONE_NUMBER_ID":   "phone",
		"WHATSAPP_APP_SECRET":        "app-secret",
		"WHATSAPP_VERIFY_TOKEN":      "verify-token",
		"METRICS_TOKEN":              "metrics-token",
		"RELEASE_SHA":                "0123456789abcdef0123456789abcdef01234567",
		"OTP_DEV_MODE":               "false",
	}
}

func lookup(values map[string]string) func(string) string {
	return func(key string) string { return values[key] }
}

func TestValidProductionEnvironment(t *testing.T) {
	if err := validateEnvironment(lookup(productionDefaults())); err != nil {
		t.Fatalf("valid production environment rejected: %v", err)
	}
}

func TestLocalEnvironmentKeepsDeveloperDefaults(t *testing.T) {
	if err := validateEnvironment(func(string) string { return "" }); err != nil {
		t.Fatalf("local environment rejected: %v", err)
	}
}

func TestProductionGuards(t *testing.T) {
	cases := []struct {
		name  string
		key   string
		value string
		want  string
	}{
		{"OTP left in development mode", "OTP_DEV_MODE", "true", "OTP_DEV_MODE"},
		{"OTP flag missing", "OTP_DEV_MODE", "", "OTP_DEV_MODE"},
		{"OTP flag misspelled", "OTP_DEV_MODE", "flase", "OTP_DEV_MODE"},
		{"environment misspelled", "APP_ENV", "prodution", "APP_ENV"},
		{"environment padded", "APP_ENV", " production ", "APP_ENV"},
		{"demo seed enabled", "TAPPIX_SEED_DEMO", "1", "TAPPIX_SEED_DEMO"},
		{"mail sent without TLS", "SMTP_TLS", "false", "SMTP_TLS"},
		{"signing secret too short", "JWT_SECRET", "short", "JWT_SECRET"},
		{"signing secret still says secret", "JWT_SECRET", "my-super-secret-value-long-enough", "JWT_SECRET"},
		{"signing secret still says change", "JWT_SECRET", "please-change-this-value-before-launch", "JWT_SECRET"},
		{"database keeps the local password", "DATABASE_URL", "postgres://tappix:tappix_local@db:5432/tappix", "DATABASE_URL"},
		{"public address is not HTTPS", "APP_URL", "http://app.tappix.kz", "APP_URL"},
		{"CORS origin differs", "WEB_ORIGIN", "https://other.tappix.kz", "WEB_ORIGIN"},
		{"metrics token missing", "METRICS_TOKEN", "", "METRICS_TOKEN"},
		{"database url missing", "DATABASE_URL", "", "DATABASE_URL"},
		{"database certificate not verified", "DATABASE_URL", "postgres://user:abc@db/app?sslmode=require", "DATABASE_URL"},
		{"fake TLS in password", "DATABASE_URL", "postgres://user:sslmode=verify-full@db/app?sslmode=disable", "DATABASE_URL"},
		{"duplicate TLS mode", "DATABASE_URL", "postgres://user:abc@db/app?sslmode=verify-full&sslmode=disable", "DATABASE_URL"},
		{"redis encryption missing", "REDIS_TLS", "", "REDIS_TLS"},
		{"integration key missing", "INTEGRATION_ENCRYPTION_KEY", "", "INTEGRATION_ENCRYPTION_KEY"},
		{"whatsapp token missing from partial configuration", "WHATSAPP_ACCESS_TOKEN", "", "WHATSAPP_ACCESS_TOKEN"},
		{"release identity missing", "RELEASE_SHA", "", "RELEASE_SHA"},
		{"demo redis password", "REDIS_PASSWORD", "Tappix2026!", "REDIS_PASSWORD"},
	}

	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			values := productionDefaults()
			values[c.key] = c.value
			err := validateEnvironment(lookup(values))
			if err == nil {
				t.Fatalf("unsafe production configuration accepted: %s=%q", c.key, c.value)
			}
			if !strings.Contains(err.Error(), c.want) {
				t.Fatalf("error does not name %s, operator cannot act on it: %v", c.want, err)
			}
		})
	}
}

func TestRedisTLSAndPoolLimits(t *testing.T) {
	options := redisOptions(lookup(productionDefaults()))
	if options.TLSConfig == nil || options.TLSConfig.InsecureSkipVerify || options.PoolSize != 20 || options.PoolTimeout != 2*time.Second {
		t.Fatal("Redis transport or resource bounds missing")
	}
}

func TestExternalProvidersMayBeDisabledInProduction(t *testing.T) {
	values := productionDefaults()
	for _, key := range []string{"SMTP_HOST", "SMTP_FROM", "SMTP_USERNAME", "SMTP_PASSWORD", "SMTP_TLS", "WHATSAPP_ACCESS_TOKEN", "WHATSAPP_PHONE_NUMBER_ID", "WHATSAPP_APP_SECRET", "WHATSAPP_VERIFY_TOKEN"} {
		values[key] = ""
	}
	if err := validateEnvironment(lookup(values)); err != nil {
		t.Fatalf("production core should start while providers await credentials: %v", err)
	}
}

// Outside production the same values must not block a developer's machine.
func TestGuardsOnlyApplyToProduction(t *testing.T) {
	values := productionDefaults()
	values["APP_ENV"] = "development"
	values["OTP_DEV_MODE"] = "true"
	values["JWT_SECRET"] = "local-dev-secret-change-before-production"
	values["APP_URL"] = "http://localhost:8088"
	if err := validateEnvironment(lookup(values)); err != nil {
		t.Fatalf("development environment rejected: %v", err)
	}
}
