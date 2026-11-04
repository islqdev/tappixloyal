package httpapi

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/redis/go-redis/v9"
)

func TestAdversarialRefreshTokenConcurrentCallsRemainSingleUse(t *testing.T) {
	a, user, company := authFixture(t)
	client := a.redis
	initialRequest := httptest.NewRequest(http.MethodPost, "/api/v1/auth/login", nil)
	_, refreshToken, err := a.issueTokens(initialRequest, user, company, "company_owner")
	if err != nil {
		t.Fatal(err)
	}
	oldKey := "refresh:" + tokenHash(refreshToken)
	t.Cleanup(func() { _ = client.Del(context.Background(), oldKey).Err() })
	if exists, err := client.Exists(t.Context(), oldKey).Result(); err != nil || exists != 1 {
		t.Fatalf("test session was not created: exists=%d err=%v", exists, err)
	}

	const callers = 20
	// Force every request to read the same old credential before any can rotate
	// it, so this reproduces GET/DEL implementations regardless of scheduling.
	var reads atomic.Int32
	readBarrier := make(chan struct{})
	client.AddHook(authRedisHook{process: func(ctx context.Context, cmd redis.Cmder, next redis.ProcessHook) error {
		err := next(ctx, cmd)
		if cmd.Name() == "get" && len(cmd.Args()) > 1 && cmd.Args()[1] == oldKey {
			if reads.Add(1) == callers {
				close(readBarrier)
			}
			select {
			case <-readBarrier:
			case <-time.After(5 * time.Second):
				return context.DeadlineExceeded
			}
		}
		return err
	}})
	ready := sync.WaitGroup{}
	ready.Add(callers)
	start := make(chan struct{})
	workers := sync.WaitGroup{}
	workers.Add(callers)
	responses := make(chan *httptest.ResponseRecorder, callers)
	for range callers {
		go func() {
			defer workers.Done()
			ready.Done()
			<-start
			body, _ := json.Marshal(refreshInput{RefreshToken: refreshToken})
			req := httptest.NewRequest(http.MethodPost, "/api/v1/auth/refresh", bytes.NewReader(body))
			rec := httptest.NewRecorder()
			a.refresh(rec, req)
			responses <- rec
		}()
	}
	ready.Wait()
	close(start)
	workers.Wait()
	close(responses)

	codes := make([]int, 0, callers)
	newTokens := make([]string, 0, callers)
	for rec := range responses {
		codes = append(codes, rec.Code)
		if rec.Code != http.StatusOK {
			continue
		}
		var envelope struct {
			Success bool `json:"success"`
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &envelope); err != nil {
			t.Fatal(err)
		}
		if !envelope.Success || strings.Contains(rec.Body.String(), "refreshToken") {
			t.Fatal("successful refresh exposed a bearer token")
		}
		newToken := authCookie(rec, "tappix_refresh")
		if newToken == "" {
			t.Fatal("successful refresh did not rotate the HttpOnly cookie")
		}
		newTokens = append(newTokens, newToken)
	}
	sort.Ints(codes)
	oldExists, err := client.Exists(t.Context(), oldKey).Result()
	if err != nil {
		t.Fatal(err)
	}
	newSessionCount := 0
	for _, token := range newTokens {
		if exists, e := client.Exists(t.Context(), "refresh:"+tokenHash(token)).Result(); e != nil {
			t.Fatal(e)
		} else if exists == 1 {
			newSessionCount++
		}
	}
	if len(newTokens) != 1 || codes[0] != http.StatusOK || codes[1] != http.StatusUnauthorized || codes[callers-1] != http.StatusUnauthorized || oldExists != 0 || newSessionCount != 1 {
		t.Fatalf("single-use refresh invariant violated: response_codes=%v new_tokens=%d live_new_sessions=%d old_token_exists=%d", codes, len(newTokens), newSessionCount, oldExists)
	}
}
