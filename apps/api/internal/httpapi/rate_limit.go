package httpapi

import (
	"context"
	"net"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/redis/go-redis/v9"
)

var admitTraffic = redis.NewScript(`
local global = tonumber(redis.call('GET', KEYS[1]) or '0')
if global >= tonumber(ARGV[1]) then return {0, 1, global} end
for i = 2, 3 do
  local count = redis.call('INCR', KEYS[i])
  if count == 1 then redis.call('PEXPIRE', KEYS[i], ARGV[i * 2]) end
  if count > tonumber(ARGV[i * 2 - 1]) then return {0, i, count} end
end
global = redis.call('INCR', KEYS[1])
if global == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[2]) end
return {1, 3, tonumber(redis.call('GET', KEYS[3]))}
`)

type requestRate struct {
	name   string
	limit  int
	window time.Duration
}

func requestRateGroup(path string) requestRate {
	name, limit := "PUBLIC", 120
	switch {
	case path == "/health":
		name, limit = "HEALTH", 30
	case path == "/api/v1/auth/login", path == "/api/v1/auth/forgot-password", path == "/api/v1/auth/reset-password", path == "/api/v1/customer/register", path == "/api/v1/customer/login", path == "/api/v1/customer/otp/request", path == "/api/v1/customer/otp/verify", strings.HasPrefix(path, "/api/v1/customer/email/"), path == "/api/v1/customer/telegram/exchange":
		name, limit = "LOGIN", 10
	case strings.HasPrefix(path, "/api/v1/staff/customers/lookup"):
		name, limit = "LOOKUP", 20
	case strings.HasPrefix(path, "/api/v1/auth/"), strings.HasPrefix(path, "/api/v1/customer/"):
		name = "AUTH"
	}
	limit, window := configuredRate(name+"_RATE_LIMIT", name+"_RATE_WINDOW", limit, time.Minute)
	return requestRate{name, limit, window}
}

func (a *api) rateLimit(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		host := clientIP(r)
		ip := net.ParseIP(host)
		if (r.Method == http.MethodGet || r.Method == http.MethodHead) && (r.URL.Path == "/metrics" || (r.URL.Path == "/health" && ip != nil && ip.IsLoopback())) {
			next.ServeHTTP(w, r)
			return
		}
		globalLimit, globalWindow := configuredRate("GLOBAL_RATE_LIMIT", "GLOBAL_RATE_WINDOW", 12000, time.Minute)
		totalLimit, totalWindow := configuredRate("TOTAL_RATE_LIMIT", "TOTAL_RATE_WINDOW", 240, time.Minute)
		group := requestRateGroup(r.URL.Path)
		// Atomically check global admission before creating keys, but charge it
		// only after per-IP admission. A blocked IP cannot exhaust others' quota.
		keys := []string{"rate:v3:{traffic}:global", "rate:v3:{traffic}:ip:" + host, "rate:v3:{traffic}:group:" + host + ":" + group.name}
		rates := []requestRate{{"GLOBAL", globalLimit, globalWindow}, {"TOTAL", totalLimit, totalWindow}, group}
		args := make([]interface{}, 0, 6)
		for _, rate := range rates {
			args = append(args, rate.limit, max(rate.window, time.Millisecond).Milliseconds())
		}
		ctx, cancel := context.WithTimeout(r.Context(), 750*time.Millisecond)
		defer cancel()
		result, err := admitTraffic.Run(ctx, a.redis, keys, args...).Int64Slice()
		if err != nil || len(result) != 3 || result[1] < 1 || result[1] > 3 {
			trafficLimiterUnavailable.Add(1)
			w.Header().Set("Retry-After", "5")
			fail(w, 503, "TRAFFIC_PROTECTION_UNAVAILABLE", "Защита сервиса временно недоступна. Попробуйте позже")
			return
		}
		rate := rates[result[1]-1]
		w.Header().Set("X-RateLimit-Limit", strconv.Itoa(rate.limit))
		w.Header().Set("X-RateLimit-Remaining", strconv.Itoa(max(0, rate.limit-int(result[2]))))
		if result[0] == 0 {
			trafficRateRejected.Add(1)
			w.Header().Set("Retry-After", strconv.Itoa(max(1, int(rate.window.Seconds()))))
			fail(w, 429, "RATE_LIMITED", "Слишком много запросов. Попробуйте позже")
			return
		}
		next.ServeHTTP(w, r)
	})
}

func configuredPositiveInt(name string, fallback int) int {
	value, err := strconv.Atoi(strings.TrimSpace(envOr(name, "")))
	if err != nil || value <= 0 {
		return fallback
	}
	return value
}
func configuredPositiveDuration(name string, fallback time.Duration) time.Duration {
	raw := strings.TrimSpace(envOr(name, ""))
	if raw == "" {
		return fallback
	}
	value, err := time.ParseDuration(raw)
	if err != nil || value <= 0 {
		return fallback
	}
	return value
}

// configuredRate accepts overrides only outside production. Invalid values and
// production deployments always use the safe defaults.
func configuredRate(limitName, windowName string, defaultLimit int, defaultWindow time.Duration) (int, time.Duration) {
	if strings.EqualFold(strings.TrimSpace(envOr("APP_ENV", "development")), "production") {
		return defaultLimit, defaultWindow
	}
	return configuredPositiveInt(limitName, defaultLimit), configuredPositiveDuration(windowName, defaultWindow)
}
