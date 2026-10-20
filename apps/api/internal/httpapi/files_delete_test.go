package httpapi

import (
	"context"
	"errors"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

// Inject transaction failures without a database; cleanup uses the real filesystem.
type fileDeleteTx struct {
	pgx.Tx
	t             *testing.T
	company       string
	id            string
	storage       string
	path          string
	deleted       bool
	pending       bool
	locked        bool
	busy          bool
	lockErr       error
	selectErr     error
	updateErr     error
	commitErr     error
	commitApplied bool
	missingFile   bool
	cancelAt      string
	cancel        context.CancelFunc
	commitAttempt bool
	rolledBack    bool
	cleanupErr    error
	cleanupMiss   bool
	cleanupCalled bool
	quotaReleased bool
}

type fileDeleteRow func(...any) error

func (row fileDeleteRow) Scan(dest ...any) error { return row(dest...) }

func (tx *fileDeleteTx) QueryRow(ctx context.Context, query string, args ...any) pgx.Row {
	return fileDeleteRow(func(dest ...any) error {
		if err := ctx.Err(); err != nil {
			return err
		}
		if query == `SELECT pg_try_advisory_xact_lock(73119020,1)` {
			tx.locked = !tx.busy && tx.lockErr == nil
			*dest[0].(*bool) = tx.locked
			return tx.lockErr
		}
		if !tx.locked || !strings.Contains(query, "company_id=$1 AND id=$2") || !strings.HasSuffix(query, "FOR UPDATE") {
			tx.t.Fatalf("file lookup must hold the backup lock and scope/lock the tenant row: %s", query)
		}
		if tx.selectErr != nil {
			return tx.selectErr
		}
		if args[0] != tx.company || args[1] != tx.id || (tx.deleted && strings.Contains(query, "deleted_at IS NULL")) {
			return pgx.ErrNoRows
		}
		*dest[0].(*string) = tx.storage
		if tx.cancelAt == "lookup" {
			tx.cancel()
		}
		return nil
	})
}

func (tx *fileDeleteTx) Exec(ctx context.Context, query string, args ...any) (pgconn.CommandTag, error) {
	if !tx.locked || !strings.HasPrefix(query, "UPDATE files SET deleted_at=") ||
		!strings.Contains(query, "WHERE company_id=$1 AND id=$2") || args[0] != tx.company || args[1] != tx.id {
		tx.t.Fatalf("logical delete must hold the backup lock and scope the tenant row: %s", query)
	}
	if err := ctx.Err(); err != nil {
		return pgconn.CommandTag{}, err
	}
	if tx.updateErr != nil {
		return pgconn.CommandTag{}, tx.updateErr
	}
	tx.pending = true
	if tx.cancelAt == "update" {
		tx.cancel()
	}
	return pgconn.NewCommandTag("UPDATE 1"), nil
}

func (tx *fileDeleteTx) Commit(ctx context.Context) error {
	tx.commitAttempt = true
	if !tx.locked {
		tx.t.Fatal("commit lost the backup advisory lock")
	}
	if !tx.missingFile {
		if _, err := os.Stat(tx.path); err != nil {
			tx.t.Errorf("physical file missing before logical delete commit: %v", err)
		}
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	if tx.commitErr != nil {
		if tx.commitApplied {
			tx.deleted, tx.pending, tx.locked = true, false, false
		}
		return tx.commitErr
	}
	tx.deleted = tx.deleted || tx.pending
	tx.pending, tx.locked = false, false
	if tx.cancelAt == "commit" {
		tx.cancel()
	}
	return nil
}

func (tx *fileDeleteTx) recordCleanup(ctx context.Context, query string, args ...any) (pgconn.CommandTag, error) {
	tx.cleanupCalled = true
	if !tx.deleted || tx.locked || tx.pending {
		tx.t.Fatal("cleanup acknowledgement before logical delete commit")
	}
	if _, err := os.Stat(tx.path); !os.IsNotExist(err) {
		tx.t.Fatalf("quota released before physical removal: %v", err)
	}
	if !strings.HasPrefix(query, "UPDATE files SET physically_deleted_at=coalesce(physically_deleted_at,now())") ||
		!strings.Contains(query, "WHERE company_id=$1 AND id=$2 AND storage_name=$3 AND deleted_at IS NOT NULL") ||
		args[0] != tx.company || args[1] != tx.id || args[2] != tx.storage {
		tx.t.Fatalf("cleanup must preserve metadata and scope the tombstone: %s", query)
	}
	if err := ctx.Err(); err != nil {
		return pgconn.CommandTag{}, err
	}
	if tx.cleanupErr != nil {
		return pgconn.CommandTag{}, tx.cleanupErr
	}
	if tx.cleanupMiss {
		return pgconn.NewCommandTag("UPDATE 0"), nil
	}
	tx.quotaReleased = true
	return pgconn.NewCommandTag("UPDATE 1"), nil
}

func (tx *fileDeleteTx) Rollback(ctx context.Context) error {
	if ctx.Err() != nil {
		tx.t.Error("rollback must work after request cancellation")
	}
	tx.rolledBack = true
	tx.pending, tx.locked = false, false
	return nil
}

func fileDeleteFixture(t *testing.T) *fileDeleteTx {
	t.Helper()
	directory := t.TempDir()
	t.Setenv("UPLOAD_DIR", directory)
	tx := &fileDeleteTx{t: t, company: "tenant-a", id: "file-a", storage: "private-file.pdf"}
	tx.path = filepath.Join(directory, tx.storage)
	if err := os.WriteFile(tx.path, []byte("keep until committed"), 0600); err != nil {
		t.Fatal(err)
	}
	return tx
}

func fileDeleteRequest(tx *fileDeleteTx, tenant string) *httptest.ResponseRecorder {
	tx.commitAttempt, tx.rolledBack, tx.cleanupCalled = false, false, false
	r := httptest.NewRequest("DELETE", "/api/v1/files/"+tx.id, nil)
	r.SetPathValue("id", tx.id)
	ctx, cancel := context.WithCancel(context.WithValue(r.Context(), identityKey, tokenClaims{CompanyID: tenant}))
	defer cancel()
	tx.cancel = cancel
	w := httptest.NewRecorder()
	deleteFileInTransaction(w, r.WithContext(ctx), tx, tx.recordCleanup)
	return w
}

func assertFileDeleteResponse(t *testing.T, tx *fileDeleteTx, w *httptest.ResponseRecorder, status int, code string) {
	t.Helper()
	if w.Code != status || (code != "" && !strings.Contains(w.Body.String(), `"`+code+`"`)) {
		t.Fatalf("response: %d %s", w.Code, w.Body.String())
	}
	if strings.Contains(w.Body.String(), tx.storage) || strings.Contains(w.Body.String(), filepath.Dir(tx.path)) {
		t.Fatal("response leaked a storage path")
	}
	if !tx.rolledBack || tx.locked || tx.pending {
		t.Fatal("transaction was not released")
	}
	if status == 200 && !tx.quotaReleased {
		t.Fatal("successful cleanup did not release quota")
	}
	if status != 200 && tx.quotaReleased {
		t.Fatal("failed delete released quota")
	}
}

func TestDeleteFileDatabaseFailurePreservesPhysicalFile(t *testing.T) {
	for _, stage := range []string{"update", "commit", "cancel after lookup", "cancel after update"} {
		t.Run(stage, func(t *testing.T) {
			tx := fileDeleteFixture(t)
			switch stage {
			case "update":
				tx.updateErr = errors.New("database failure " + tx.path)
			case "commit":
				tx.commitErr = errors.New("commit failure " + tx.path)
			case "cancel after lookup":
				tx.cancelAt = "lookup"
			case "cancel after update":
				tx.cancelAt = "update"
			}
			w := fileDeleteRequest(tx, tx.company)
			assertFileDeleteResponse(t, tx, w, 500, "DATABASE_ERROR")
			if tx.deleted {
				t.Fatal("failed transaction committed a delete")
			}
			data, err := os.ReadFile(tx.path)
			if err != nil || string(data) != "keep until committed" {
				t.Fatalf("active file lost after database failure: data=%q err=%v", data, err)
			}
		})
	}
}

func TestDeleteFileCommitsBeforeCleanup(t *testing.T) {
	tx := fileDeleteFixture(t)
	w := fileDeleteRequest(tx, tx.company)
	assertFileDeleteResponse(t, tx, w, 200, "")
	if !tx.deleted || !tx.commitAttempt || !strings.Contains(w.Body.String(), `"deleted":true`) {
		t.Fatal("successful delete did not commit")
	}
	if _, err := os.Stat(tx.path); !os.IsNotExist(err) {
		t.Fatalf("physical file remains: %v", err)
	}
}

func TestDeleteFileUncertainCommitRetainsBytesForRetry(t *testing.T) {
	tx := fileDeleteFixture(t)
	// The server commits but the client loses the acknowledgement.
	tx.commitApplied = true
	tx.commitErr = errors.New("connection lost " + tx.path)
	w := fileDeleteRequest(tx, tx.company)
	assertFileDeleteResponse(t, tx, w, 500, "DATABASE_ERROR")
	if !tx.deleted {
		t.Fatal("fixture did not simulate a committed transaction")
	}
	data, err := os.ReadFile(tx.path)
	if err != nil || string(data) != "keep until committed" {
		t.Fatalf("uncertain commit lost physical data: data=%q err=%v", data, err)
	}
	tx.commitErr = nil
	w = fileDeleteRequest(tx, tx.company)
	assertFileDeleteResponse(t, tx, w, 200, "")
	if _, err := os.Stat(tx.path); !os.IsNotExist(err) {
		t.Fatalf("retry after uncertain commit did not clean up: %v", err)
	}
}

func TestDeleteFileCleanupFailureCanBeRetried(t *testing.T) {
	tx := fileDeleteFixture(t)
	// A nonempty directory fails os.Remove even when Docker runs tests as root.
	if err := os.Remove(tx.path); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(tx.path, 0700); err != nil {
		t.Fatal(err)
	}
	child := filepath.Join(tx.path, "leftover")
	if err := os.WriteFile(child, []byte("recoverable"), 0600); err != nil {
		t.Fatal(err)
	}
	w := fileDeleteRequest(tx, tx.company)
	assertFileDeleteResponse(t, tx, w, 500, "STORAGE_ERROR")
	if !tx.deleted {
		t.Fatal("cleanup failure left the row active")
	}
	if _, err := os.Stat(child); err != nil {
		t.Fatalf("cleanup failure lost recoverable content: %v", err)
	}
	w = fileDeleteRequest(tx, "tenant-b")
	assertFileDeleteResponse(t, tx, w, 404, "FILE_NOT_FOUND")
	if _, err := os.Stat(child); err != nil {
		t.Fatal("another tenant cleaned up the deleted file")
	}
	if err := os.Remove(child); err != nil {
		t.Fatal(err)
	}
	w = fileDeleteRequest(tx, tx.company)
	assertFileDeleteResponse(t, tx, w, 200, "")
	if _, err := os.Stat(tx.path); !os.IsNotExist(err) {
		t.Fatalf("retry did not clean up the tombstone's file: %v", err)
	}
	tx.missingFile = true
	w = fileDeleteRequest(tx, tx.company)
	assertFileDeleteResponse(t, tx, w, 200, "")
}

func TestDeleteFileRejectsUnavailableLockOrWrongTenant(t *testing.T) {
	for _, scenario := range []string{"backup busy", "lock error", "wrong tenant", "lookup error"} {
		t.Run(scenario, func(t *testing.T) {
			tx := fileDeleteFixture(t)
			tenant, status, code := tx.company, 429, "STORAGE_BUSY"
			switch scenario {
			case "backup busy":
				tx.busy = true
			case "lock error":
				tx.lockErr = errors.New("lock error " + tx.path)
			case "wrong tenant":
				tenant, status, code = "tenant-b", 404, "FILE_NOT_FOUND"
			case "lookup error":
				tx.selectErr = errors.New("lookup error " + tx.path)
				status, code = 500, "DATABASE_ERROR"
			}
			w := fileDeleteRequest(tx, tenant)
			assertFileDeleteResponse(t, tx, w, status, code)
			if tx.deleted || tx.commitAttempt {
				t.Fatal("rejected delete changed the database")
			}
			if _, err := os.Stat(tx.path); err != nil {
				t.Fatalf("rejected delete removed the file: %v", err)
			}
		})
	}
}

func TestDeleteFileMissingPhysicalFileIsIdempotent(t *testing.T) {
	tx := fileDeleteFixture(t)
	if err := os.Remove(tx.path); err != nil {
		t.Fatal(err)
	}
	tx.missingFile = true
	w := fileDeleteRequest(tx, tx.company)
	assertFileDeleteResponse(t, tx, w, 200, "")
	if !tx.deleted {
		t.Fatal("missing file prevented logical delete")
	}
}

func TestDeleteFileCleanupAcknowledgementFailureRetainsQuota(t *testing.T) {
	for _, scenario := range []string{"database error", "cancel after commit", "missing tombstone"} {
		t.Run(scenario, func(t *testing.T) {
			tx := fileDeleteFixture(t)
			switch scenario {
			case "database error":
				tx.cleanupErr = errors.New("cleanup acknowledgement " + tx.path)
			case "cancel after commit":
				tx.cancelAt = "commit"
			case "missing tombstone":
				tx.cleanupMiss = true
			}
			w := fileDeleteRequest(tx, tx.company)
			assertFileDeleteResponse(t, tx, w, 500, "DATABASE_ERROR")
			if !tx.deleted || !tx.cleanupCalled {
				t.Fatal("fixture did not reach cleanup acknowledgement")
			}
			if _, err := os.Stat(tx.path); !os.IsNotExist(err) {
				t.Fatalf("physical cleanup failed: %v", err)
			}
			tx.cleanupErr, tx.cleanupMiss, tx.cancelAt, tx.missingFile = nil, false, "", true
			w = fileDeleteRequest(tx, tx.company)
			assertFileDeleteResponse(t, tx, w, 200, "")
		})
	}
}
