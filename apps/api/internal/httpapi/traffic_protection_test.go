package httpapi

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/redis/go-redis/v9"
)

func TestTrafficMetricsHaveBoundedLabels(t *testing.T) {
	for _, path := range []string{"/random-one", "/random-two", "/api/v1/unrecognized/abc"} {
		if got := telemetryRoute(httptest.NewRequest("GET", path, nil)); got != "unmatched" {
			t.Fatalf("attacker-controlled route label: %q", got)
		}
	}
	if telemetryMethod("ATTACKER-METHOD") != "OTHER" {
		t.Fatal("unbounded method label")
	}
}

func TestRequestCapacityRejectsExcessAndReleasesSlot(t *testing.T) {
	entered, release := make(chan struct{}), make(chan struct{})
	var calls atomic.Int32
	handler := requestCapacity(1, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if calls.Add(1) == 1 {
			close(entered)
			<-release
		}
		w.WriteHeader(204)
	}))
	done := make(chan struct{})
	go func() {
		defer close(done)
		handler.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("GET", "/", nil))
	}()
	<-entered
	w := httptest.NewRecorder()
	handler.ServeHTTP(w, httptest.NewRequest("GET", "/", nil))
	close(release)
	<-done
	if w.Code != 503 {
		t.Fatalf("capacity status: %d", w.Code)
	}
	w = httptest.NewRecorder()
	handler.ServeHTTP(w, httptest.NewRequest("GET", "/", nil))
	if w.Code != 204 {
		t.Fatalf("slot leaked: %d", w.Code)
	}
	r := httptest.NewRequest("POST", "/", nil)
	r.ContentLength = (10 << 20) + 1
	w = httptest.NewRecorder()
	handler.ServeHTTP(w, r)
	if w.Code != 413 || calls.Load() != 2 {
		t.Fatal("oversized request reached handler")
	}
}

func TestTrafficLimitSharedAcrossPathsAndAtomic(t *testing.T) {
	addr := os.Getenv("OTP_TEST_REDIS")
	if addr == "" {
		t.Skip("requires isolated OTP_TEST_REDIS")
	}
	t.Setenv("APP_ENV", "test")
	t.Setenv("PUBLIC_RATE_LIMIT", "7")
	cache := redis.NewClient(&redis.Options{Addr: addr})
	defer cache.Close()
	host := fmt.Sprintf("198.51.100.%d", time.Now().UnixNano()%200+1)
	keys := []string{"rate:v3:{traffic}:ip:" + host, "rate:v3:{traffic}:group:" + host + ":PUBLIC"}
	defer cache.Del(t.Context(), keys...)
	handler := (&api{redis: cache}).rateLimit(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(204) }))
	var accepted atomic.Int32
	var wg sync.WaitGroup
	for i := 0; i < 30; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			r := httptest.NewRequest("GET", fmt.Sprintf("/api/v1/random-%d", i), nil)
			r.RemoteAddr = host + ":1234"
			w := httptest.NewRecorder()
			handler.ServeHTTP(w, r)
			if w.Code == 204 {
				accepted.Add(1)
			} else if w.Code != 429 {
				t.Errorf("unexpected status %d", w.Code)
			}
		}(i)
	}
	wg.Wait()
	if accepted.Load() != 7 {
		t.Fatalf("rotating paths bypassed limit: accepted %d", accepted.Load())
	}
	for _, key := range keys {
		if ttl := cache.TTL(t.Context(), key).Val(); ttl <= 0 || ttl > time.Minute {
			t.Fatalf("unbounded key TTL: %s", ttl)
		}
	}
}

func TestTrafficAdmissionRejectsWithoutChargingGlobalBudget(t *testing.T) {
	addr := os.Getenv("OTP_TEST_REDIS")
	if addr == "" {
		t.Skip("requires isolated OTP_TEST_REDIS")
	}
	cache := redis.NewClient(&redis.Options{Addr: addr})
	defer cache.Close()
	prefix := fmt.Sprintf("test:traffic:%d:", time.Now().UnixNano())
	keys := []string{prefix + "global", prefix + "ip", prefix + "group"}
	defer cache.Del(t.Context(), append(keys, prefix+"other-ip", prefix+"other-group")...)
	for i := 0; i < 30; i++ {
		result, err := admitTraffic.Run(t.Context(), cache, keys, 5, 60000, 2, 60000, 2, 60000).Int64Slice()
		if err != nil {
			t.Fatal(err)
		}
		if (result[0] == 1) != (i < 2) {
			t.Fatal("unexpected admission")
		}
	}
	if cache.Get(t.Context(), keys[0]).Val() != "2" {
		t.Fatal("rejected source exhausted global admission")
	}
	other := []string{keys[0], prefix + "other-ip", prefix + "other-group"}
	result, err := admitTraffic.Run(t.Context(), cache, other, 5, 60000, 2, 60000, 2, 60000).Int64Slice()
	if err != nil || result[0] != 1 {
		t.Fatal("unrelated source blocked")
	}
	if err := cache.Set(t.Context(), keys[0], 5, time.Minute).Err(); err != nil {
		t.Fatal(err)
	}
	fresh := []string{keys[0], prefix + "new-ip", prefix + "new-group"}
	defer cache.Del(t.Context(), fresh[1:]...)
	result, err = admitTraffic.Run(t.Context(), cache, fresh, 5, 60000, 2, 60000, 2, 60000).Int64Slice()
	if err != nil || result[0] != 0 || result[1] != 1 {
		t.Fatal("global capacity bypassed")
	}
	if cache.Exists(t.Context(), fresh[1:]...).Val() != 0 {
		t.Fatal("exhausted budget still creates attacker keys")
	}
}

func TestPublicRateLimitFailsClosed(t *testing.T) {
	cache := redis.NewClient(&redis.Options{Addr: "127.0.0.1:1", MaxRetries: -1, DialTimeout: 20 * time.Millisecond})
	defer cache.Close()
	a := &api{redis: cache}
	w := httptest.NewRecorder()
	a.rateLimit(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(204) })).ServeHTTP(w, httptest.NewRequest("GET", "/api/v1/public/anything", nil))
	if w.Code != 503 {
		t.Fatalf("unavailable limiter allowed request: %d", w.Code)
	}
}

func TestClientIPRejectsMalformedForwardedValues(t *testing.T) {
	r := httptest.NewRequest("GET", "/", nil)
	r.RemoteAddr = "172.18.0.5:1234"
	r.Header.Set("X-Real-IP", strings.Repeat("x", 10000))
	r.Header.Set("X-Forwarded-For", "not-an-ip")
	if got := clientIP(r); got != "172.18.0.5" {
		t.Fatal("unvalidated value used as IP bucket")
	}
}
