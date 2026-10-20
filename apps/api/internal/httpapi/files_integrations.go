package httpapi

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

var allowedContentTypes = map[string]string{"image/jpeg": ".jpg", "image/png": ".png", "image/webp": ".webp", "application/pdf": ".pdf"}

type integrationInput struct {
	TelegramEnabled bool   `json:"telegramEnabled"`
	SMSEnabled      bool   `json:"smsEnabled"`
	WebhookURL      string `json:"webhookUrl"`
	CRMName         string `json:"crmName"`
}

func (a *api) uploadFile(w http.ResponseWriter, r *http.Request) {
	r.Body = http.MaxBytesReader(w, r.Body, 10<<20)
	if err := r.ParseMultipartForm(10 << 20); err != nil {
		fail(w, 413, "FILE_TOO_LARGE", "Файл превышает 10 МБ")
		return
	}
	defer r.MultipartForm.RemoveAll()
	file, header, err := r.FormFile("file")
	if err != nil {
		fail(w, 422, "FILE_REQUIRED", "Выберите файл")
		return
	}
	defer file.Close()
	head := make([]byte, 512)
	n, _ := file.Read(head)
	contentType := http.DetectContentType(head[:n])
	extension, ok := allowedContentTypes[contentType]
	if !ok {
		fail(w, 422, "FILE_TYPE_NOT_ALLOWED", "Разрешены JPG, PNG, WebP и PDF")
		return
	}
	kind := r.FormValue("kind")
	if kind == "" || contentType == "application/pdf" {
		kind = "document"
	}
	if kind != "document" && kind != "asset" && kind != "logo" {
		fail(w, 422, "FILE_KIND_NOT_ALLOWED", "Выберите тип файла: документ, изображение или логотип")
		return
	}
	if _, err = file.Seek(0, io.SeekStart); err != nil {
		fail(w, 500, "FILE_ERROR", "Не удалось прочитать файл")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
	defer cancel()
	tx, err := a.db.Begin(ctx)
	if err != nil {
		fail(w, 503, "STORAGE_UNAVAILABLE", "Хранилище временно недоступно")
		return
	}
	defer tx.Rollback(context.Background())
	// All API replicas share this lock: quota check and insert must be atomic.
	var locked bool
	if err = tx.QueryRow(ctx, `SELECT pg_try_advisory_xact_lock(73119020,1)`).Scan(&locked); err != nil || !locked {
		fail(w, 429, "STORAGE_BUSY", "Хранилище занято. Повторите загрузку")
		return
	}
	var totalBytes, tenantBytes, totalFiles, tenantFiles int64
	// Tombstones still consume disk capacity until physical cleanup is confirmed.
	err = tx.QueryRow(ctx, `SELECT coalesce(sum(size_bytes),0),coalesce(sum(size_bytes) FILTER(WHERE company_id=$1),0),count(*),count(*) FILTER(WHERE company_id=$1) FROM files WHERE physically_deleted_at IS NULL`, companyID(r)).Scan(&totalBytes, &tenantBytes, &totalFiles, &tenantFiles)
	if err != nil {
		fail(w, 503, "STORAGE_UNAVAILABLE", "Не удалось проверить объём хранилища")
		return
	}
	if header.Size > int64(configuredPositiveInt("UPLOAD_COMPANY_MAX_BYTES", 250<<20))-tenantBytes ||
		header.Size > int64(configuredPositiveInt("UPLOAD_TOTAL_MAX_BYTES", 2<<30))-totalBytes ||
		tenantFiles >= int64(configuredPositiveInt("UPLOAD_COMPANY_MAX_FILES", 1000)) ||
		totalFiles >= int64(configuredPositiveInt("UPLOAD_TOTAL_MAX_FILES", 8000)) {
		fail(w, 413, "STORAGE_QUOTA_EXCEEDED", "Лимит хранилища исчерпан. Удалите ненужные файлы или обратитесь в поддержку")
		return
	}
	random := make([]byte, 20)
	if _, err = rand.Read(random); err != nil {
		fail(w, 500, "STORAGE_ERROR", "Не удалось сохранить файл")
		return
	}
	storageName := hex.EncodeToString(random) + extension
	directory := envValue("UPLOAD_DIR", "/data/uploads")
	if err = os.MkdirAll(directory, 0750); err != nil {
		fail(w, 500, "STORAGE_ERROR", "Хранилище недоступно")
		return
	}
	destination := filepath.Join(directory, storageName)
	output, err := os.OpenFile(destination, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0640)
	if err != nil {
		fail(w, 500, "STORAGE_ERROR", "Не удалось сохранить файл")
		return
	}
	size, copyErr := io.Copy(output, file)
	closeErr := output.Close()
	if copyErr != nil || closeErr != nil || size <= 0 || size > 10<<20 {
		_ = os.Remove(destination)
		fail(w, 500, "FILE_ERROR", "Не удалось сохранить файл")
		return
	}
	claims, _ := r.Context().Value(identityKey).(tokenClaims)
	var id string
	err = tx.QueryRow(ctx, `INSERT INTO files(company_id,uploaded_by,kind,original_name,storage_name,content_type,size_bytes) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id`, claims.CompanyID, claims.Subject, kind, filepath.Base(header.Filename), storageName, contentType, size).Scan(&id)
	if err == nil {
		err = tx.Commit(ctx)
	}
	if err != nil {
		_ = os.Remove(destination)
		fail(w, 500, "DATABASE_ERROR", "Не удалось зарегистрировать файл")
		return
	}
	write(w, 201, envelope{Success: true, Data: map[string]any{"id": id, "name": header.Filename, "contentType": contentType, "size": size, "url": "/api/v1/public/files/" + id}})
}
func (a *api) publicFile(w http.ResponseWriter, r *http.Request) {
	var storageName, contentType, tenant, kind string
	err := a.db.QueryRow(r.Context(), `SELECT storage_name,content_type,company_id,kind FROM files WHERE id=$1 AND deleted_at IS NULL`, r.PathValue("id")).Scan(&storageName, &contentType, &tenant, &kind)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	cacheControl := "public, max-age=31536000, immutable"
	// Only explicitly public branding assets may bypass tenant authorization.
	publicImage := (kind == "asset" || kind == "logo") &&
		(contentType == "image/jpeg" || contentType == "image/png" || contentType == "image/webp")
	if !publicImage {
		cacheControl = "private, no-store"
		w.Header().Set("Cache-Control", cacheControl)
		allowed := false
		a.authenticate(a.requirePermission("files.read", http.HandlerFunc(func(w http.ResponseWriter, authenticated *http.Request) {
			if companyID(authenticated) != tenant {
				http.NotFound(w, authenticated)
				return
			}
			allowed = true
		}))).ServeHTTP(w, r)
		if !allowed {
			return
		}
	}
	path := filepath.Join(envValue("UPLOAD_DIR", "/data/uploads"), filepath.Base(storageName))
	file, err := os.Open(path)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	defer file.Close()
	stat, err := file.Stat()
	if err != nil || !stat.Mode().IsRegular() {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Content-Type", contentType)
	w.Header().Set("Cache-Control", cacheControl)
	http.ServeContent(w, r, storageName, stat.ModTime(), file)
}
func (a *api) listFiles(w http.ResponseWriter, r *http.Request) {
	rows, err := a.db.Query(r.Context(), `SELECT id,kind,original_name,content_type,size_bytes,created_at FROM files WHERE company_id=$1 AND deleted_at IS NULL ORDER BY created_at DESC`, companyID(r))
	if err != nil {
		fail(w, 500, "DATABASE_ERROR", "Не удалось загрузить файлы")
		return
	}
	defer rows.Close()
	items := []map[string]any{}
	for rows.Next() {
		var id, kind, name, contentType string
		var size int64
		var created time.Time
		if err := rows.Scan(&id, &kind, &name, &contentType, &size, &created); err != nil {
			fail(w, 500, "DATABASE_ERROR", "Не удалось загрузить файлы")
			return
		}
		items = append(items, map[string]any{"id": id, "kind": kind, "name": name, "contentType": contentType, "size": size, "createdAt": created, "url": "/api/v1/public/files/" + id})
	}
	if rows.Err() != nil {
		fail(w, 500, "DATABASE_ERROR", "Не удалось загрузить файлы")
		return
	}
	write(w, 200, envelope{Success: true, Data: items})
}
func (a *api) deleteFile(w http.ResponseWriter, r *http.Request) {
	tx, err := a.db.Begin(r.Context())
	if err != nil {
		fail(w, 503, "STORAGE_UNAVAILABLE", "Хранилище временно недоступно")
		return
	}
	deleteFileInTransaction(w, r, tx, a.db.Exec)
}

func deleteFileInTransaction(w http.ResponseWriter, r *http.Request, tx pgx.Tx, recordCleanup func(context.Context, string, ...any) (pgconn.CommandTag, error)) {
	defer tx.Rollback(context.Background())
	var locked bool
	if err := tx.QueryRow(r.Context(), `SELECT pg_try_advisory_xact_lock(73119020,1)`).Scan(&locked); err != nil || !locked {
		fail(w, 429, "STORAGE_BUSY", "Хранилище занято. Повторите удаление")
		return
	}
	var storage string
	// Keep tombstones addressable so a failed physical cleanup can be retried.
	err := tx.QueryRow(r.Context(), `SELECT storage_name FROM files WHERE company_id=$1 AND id=$2 FOR UPDATE`, companyID(r), r.PathValue("id")).Scan(&storage)
	if errors.Is(err, pgx.ErrNoRows) {
		fail(w, 404, "FILE_NOT_FOUND", "Файл не найден")
		return
	}
	if err != nil {
		fail(w, 500, "DATABASE_ERROR", "Не удалось завершить удаление")
		return
	}
	_, err = tx.Exec(r.Context(), `UPDATE files SET deleted_at=coalesce(deleted_at,now()) WHERE company_id=$1 AND id=$2`, companyID(r), r.PathValue("id"))
	if err == nil {
		err = tx.Commit(r.Context())
	}
	if err != nil {
		fail(w, 500, "DATABASE_ERROR", "Не удалось завершить удаление")
		return
	}
	// Commit under the backup lock before unlinking. A backup starting after
	// commit excludes this tombstone; a failed/uncertain commit retains the bytes.
	if err = os.Remove(filepath.Join(envValue("UPLOAD_DIR", "/data/uploads"), filepath.Base(storage))); err != nil && !os.IsNotExist(err) {
		fail(w, 500, "STORAGE_ERROR", "Файл скрыт, но очистка хранилища не завершена. Повторите удаление")
		return
	}
	// Release quota only after unlink, using a separate committed statement.
	// Failure leaves capacity reserved; retrying DELETE repairs the marker.
	tag, err := recordCleanup(r.Context(), `UPDATE files SET physically_deleted_at=coalesce(physically_deleted_at,now()) WHERE company_id=$1 AND id=$2 AND storage_name=$3 AND deleted_at IS NOT NULL`, companyID(r), r.PathValue("id"), storage)
	if err != nil || tag.RowsAffected() != 1 {
		fail(w, 500, "DATABASE_ERROR", "Не удалось завершить удаление. Повторите удаление")
		return
	}
	write(w, 200, envelope{Success: true, Data: map[string]bool{"deleted": true}})
}
func (a *api) getIntegrations(w http.ResponseWriter, r *http.Request) {
	var in integrationInput
	err := a.db.QueryRow(r.Context(), `SELECT telegram_enabled,sms_enabled,coalesce(webhook_url,''),coalesce(crm_name,'') FROM integration_settings WHERE company_id=$1`, companyID(r)).Scan(&in.TelegramEnabled, &in.SMSEnabled, &in.WebhookURL, &in.CRMName)
	if err != nil {
		write(w, 200, envelope{Success: true, Data: in})
		return
	}
	write(w, 200, envelope{Success: true, Data: in})
}
func (a *api) updateIntegrations(w http.ResponseWriter, r *http.Request) {
	var in integrationInput
	if !decode(w, r, &in) {
		return
	}
	if in.WebhookURL != "" && !strings.HasPrefix(in.WebhookURL, "https://") {
		fail(w, 422, "VALIDATION_ERROR", "Webhook должен использовать HTTPS")
		return
	}
	_, err := a.db.Exec(r.Context(), `INSERT INTO integration_settings(company_id,telegram_enabled,sms_enabled,webhook_url,crm_name) VALUES($1,$2,$3,$4,$5) ON CONFLICT(company_id) DO UPDATE SET telegram_enabled=excluded.telegram_enabled,sms_enabled=excluded.sms_enabled,webhook_url=excluded.webhook_url,crm_name=excluded.crm_name,updated_at=now()`, companyID(r), in.TelegramEnabled, in.SMSEnabled, in.WebhookURL, in.CRMName)
	if err != nil {
		fail(w, 500, "DATABASE_ERROR", "Не удалось сохранить интеграции")
		return
	}
	write(w, 200, envelope{Success: true, Data: in})
}
