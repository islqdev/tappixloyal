package main

import (
	"crypto/rand"
	"encoding/hex"
	"os"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"
)

func TestDatabaseRuntimeRoleGuard(t *testing.T) {
	dsn := os.Getenv("HARDENING_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("requires disposable HARDENING_TEST_DATABASE_URL")
	}
	config, err := pgxpool.ParseConfig(dsn)
	if err != nil {
		t.Fatal(err)
	}
	if config.ConnConfig.Database != "tappix_hardening_test" {
		t.Fatal("refusing non-disposable database")
	}
	db, err := pgxpool.NewWithConfig(t.Context(), config)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if err := validateDatabaseRole(t.Context(), db); err == nil {
		t.Fatal("superuser accepted")
	}
	secret := make([]byte, 32)
	if _, err := rand.Read(secret); err != nil {
		t.Fatal(err)
	}
	password := hex.EncodeToString(secret)
	_, err = db.Exec(t.Context(), `
		CREATE ROLE hardening_runtime LOGIN BYPASSRLS PASSWORD '`+password+`';
		CREATE ROLE hardening_migrator;
		CREATE TABLE public.hardening_probe (id int);
		ALTER TABLE public.hardening_probe OWNER TO hardening_migrator;
		REVOKE CREATE ON SCHEMA public FROM PUBLIC;
		GRANT USAGE ON SCHEMA public TO hardening_runtime;
		GRANT SELECT, INSERT, UPDATE, DELETE ON public.hardening_probe TO hardening_runtime;
	`)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Exec(t.Context(), `DROP TABLE public.hardening_probe; DROP OWNED BY hardening_runtime; DROP ROLE hardening_runtime; DROP ROLE hardening_migrator`)
	config.ConnConfig.User = "hardening_runtime"
	config.ConnConfig.Password = password
	runtime, err := pgxpool.NewWithConfig(t.Context(), config)
	if err != nil {
		t.Fatal(err)
	}
	defer runtime.Close()
	if err := validateDatabaseRole(t.Context(), runtime); err != nil {
		t.Fatalf("least-privilege role rejected: %v", err)
	}
	for _, item := range []struct{ grant, revoke string }{
		{"ALTER ROLE hardening_runtime CREATEROLE", "ALTER ROLE hardening_runtime NOCREATEROLE"},
		{"ALTER ROLE hardening_runtime NOBYPASSRLS", "ALTER ROLE hardening_runtime BYPASSRLS"},
		{"GRANT CREATE ON DATABASE tappix_hardening_test TO hardening_runtime", "REVOKE CREATE ON DATABASE tappix_hardening_test FROM hardening_runtime"},
		{"GRANT pg_execute_server_program TO hardening_runtime", "REVOKE pg_execute_server_program FROM hardening_runtime"},
		{"ALTER ROLE hardening_runtime CREATEDB", "ALTER ROLE hardening_runtime NOCREATEDB"},
		{"GRANT CREATE ON SCHEMA public TO hardening_runtime", "REVOKE CREATE ON SCHEMA public FROM hardening_runtime"},
		{"GRANT hardening_migrator TO hardening_runtime", "REVOKE hardening_migrator FROM hardening_runtime"},
	} {
		if _, err := db.Exec(t.Context(), item.grant); err != nil {
			t.Fatal(err)
		}
		if err := validateDatabaseRole(t.Context(), runtime); err == nil {
			t.Errorf("unsafe privilege accepted: %s", item.grant)
		}
		if _, err := db.Exec(t.Context(), item.revoke); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := runtime.Exec(t.Context(), "INSERT INTO public.hardening_probe VALUES (1)"); err != nil {
		t.Fatal("DML permission broken")
	}
	if _, err := runtime.Exec(t.Context(), "DROP TABLE public.hardening_probe"); err == nil {
		t.Fatal("runtime role can drop table")
	}
}
