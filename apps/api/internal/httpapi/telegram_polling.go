package httpapi

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"os"
	"strings"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/redis/go-redis/v9"
)

func StartTelegramPoller(ctx context.Context, db *pgxpool.Pool, cache *redis.Client) {
	if os.Getenv("TELEGRAM_DELIVERY_MODE") != "polling" || !telegramConfigured() {
		return
	}
	a := &api{db: db, redis: cache}
	token := os.Getenv("TELEGRAM_BOT_TOKEN")
	client := &http.Client{Timeout: 35 * time.Second}
	var offset int64
	for ctx.Err() == nil {
		updates, err := telegramFetchUpdates(ctx, client, telegramAPIBase, token, offset)
		if err == nil {
			for _, update := range updates {
				if err = a.processTelegramUpdate(ctx, update); err != nil {
					break
				}
				offset = update.UpdateID + 1
			}
		}
		if err != nil && ctx.Err() == nil {
			slog.Warn("telegram polling failed", "error", err)
			select {
			case <-ctx.Done():
			case <-time.After(2 * time.Second):
			}
		}
	}
}

func telegramFetchUpdates(ctx context.Context, client *http.Client, base, token string, offset int64) ([]telegramUpdate, error) {
	body, err := json.Marshal(map[string]any{
		"offset": offset, "limit": 50, "timeout": 25,
		"allowed_updates": []string{"message", "callback_query"},
	})
	if err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, strings.TrimRight(base, "/")+"/bot"+token+"/getUpdates", bytes.NewReader(body))
	if err != nil {
		return nil, errors.New("telegram polling request could not be created")
	}
	req.Header.Set("Content-Type", "application/json")
	response, err := client.Do(req)
	if err != nil {
		return nil, errors.New("telegram polling request failed")
	}
	defer response.Body.Close()
	var result struct {
		OK     bool             `json:"ok"`
		Result []telegramUpdate `json:"result"`
	}
	if err := json.NewDecoder(io.LimitReader(response.Body, 1<<20)).Decode(&result); err != nil {
		return nil, errors.New("telegram polling response invalid")
	}
	if response.StatusCode != http.StatusOK || !result.OK {
		return nil, fmt.Errorf("telegram polling returned status %d", response.StatusCode)
	}
	return result.Result, nil
}
