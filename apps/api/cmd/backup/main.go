package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"strconv"
	"syscall"
	"time"

	"github.com/jackc/pgx/v5"
)

type contextWriter struct {
	ctx context.Context
	out io.Writer
}

func (w contextWriter) Write(p []byte) (int, error) {
	if err := w.ctx.Err(); err != nil {
		return 0, err
	}
	return w.out.Write(p)
}

type contextReader struct {
	ctx context.Context
	in  io.Reader
}

func (r contextReader) Read(p []byte) (int, error) {
	if err := r.ctx.Err(); err != nil {
		return 0, err
	}
	return r.in.Read(p)
}

func snapshot(ctx context.Context, out io.Writer, limit int64) error {
	if os.Getenv("DATABASE_URL") == "" || !filepath.IsAbs(os.Getenv("UPLOAD_DIR")) || !filepath.IsAbs(os.Getenv("BACKUP_WORK_DIR")) {
		return errors.New("explicit database, uploads and staging paths are required")
	}
	conn, err := pgx.Connect(ctx, os.Getenv("DATABASE_URL"))
	if err != nil {
		return err
	}
	defer conn.Close(context.Background())
	// Match upload/delete's advisory lock. Acquire before starting the snapshot
	// so a writer that just committed cannot leave stale file metadata in it.
	var locked bool
	if err = conn.QueryRow(ctx, `SELECT pg_try_advisory_lock(73119020,1)`).Scan(&locked); err != nil {
		return err
	}
	if !locked {
		return errors.New("file mutation in progress; retry backup")
	}
	tx, err := conn.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly})
	if err != nil {
		return err
	}
	defer tx.Rollback(context.Background())
	if _, err = tx.Exec(ctx, `SET LOCAL row_security=off`); err != nil {
		return err
	}
	var snap string
	var migration int64
	var dirty, hasDirty bool
	if err = tx.QueryRow(ctx, `SELECT pg_export_snapshot()`).Scan(&snap); err != nil {
		return err
	}
	if err = tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM pg_attribute WHERE attrelid='schema_migrations'::regclass AND attname='dirty' AND NOT attisdropped)`).Scan(&hasDirty); err != nil {
		return err
	}
	// Older installations record one row per applied migration.
	if hasDirty {
		var count int
		if err = tx.QueryRow(ctx, `SELECT count(*),max(version),bool_or(dirty) FROM schema_migrations`).Scan(&count, &migration, &dirty); err != nil {
			return err
		}
		if count != 1 {
			return errors.New("invalid migration journal")
		}
	} else if err = tx.QueryRow(ctx, `SELECT max(version::bigint) FROM schema_migrations`).Scan(&migration); err != nil {
		return err
	}
	if migration < 0 {
		return errors.New("invalid migration version")
	}
	if dirty {
		return errors.New("migration is dirty")
	}
	rows, err := tx.Query(ctx, `SELECT storage_name,size_bytes FROM files WHERE deleted_at IS NULL ORDER BY storage_name`)
	if err != nil {
		return err
	}
	files := []fileRecord{}
	var total int64
	for rows.Next() {
		var f fileRecord
		if err = rows.Scan(&f.Name, &f.Size); err != nil {
			rows.Close()
			return err
		}
		if f.Size < 0 || f.Size > limit-total || len(files) >= 100000 {
			rows.Close()
			return errArchive
		}
		total += f.Size
		files = append(files, f)
	}
	rows.Close()
	if err = rows.Err(); err != nil {
		return err
	}
	work, err := os.MkdirTemp(os.Getenv("BACKUP_WORK_DIR"), "tappix-snapshot-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(work)
	path := filepath.Join(work, "database.dump")
	f, err := os.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return err
	}
	cmd := exec.CommandContext(ctx, "pg_dump", "--no-password", "--format=custom", "--no-owner", "--no-privileges", "--snapshot="+snap)
	cmd.Stdout = &limitedWriter{w: f, remaining: limit - total}
	cmd.Stderr = io.Discard
	runErr := cmd.Run()
	closeErr := f.Close()
	if runErr != nil {
		return runErr
	}
	if closeErr != nil {
		return closeErr
	}
	if err = ctx.Err(); err != nil {
		return err
	}
	return packBundle(contextWriter{ctx, out}, path, os.Getenv("UPLOAD_DIR"), files, migration, limit)
}

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()
	ctx, cancel := context.WithTimeout(ctx, 2*time.Hour)
	defer cancel()
	limit := int64(20 << 30)
	var err error
	if value := os.Getenv("BACKUP_MAX_BYTES"); value != "" {
		limit, err = strconv.ParseInt(value, 10, 64)
		if err != nil || limit < 1 || limit > 1<<40 {
			fmt.Fprintln(os.Stderr, "Invalid backup limit")
			os.Exit(2)
		}
	}
	switch {
	case len(os.Args) == 2 && os.Args[1] == "snapshot":
		err = snapshot(ctx, os.Stdout, limit)
	case len(os.Args) == 3 && os.Args[1] == "restore":
		err = restoreBundle(contextReader{ctx, os.Stdin}, os.Args[2], limit)
	default:
		err = errors.New("expected snapshot or restore NEW_ABSOLUTE_DIRECTORY")
	}
	// Driver and subprocess errors may contain connection details; keep private.
	if err != nil {
		fmt.Fprintln(os.Stderr, "Backup operation failed; no success recorded")
		os.Exit(1)
	}
}
