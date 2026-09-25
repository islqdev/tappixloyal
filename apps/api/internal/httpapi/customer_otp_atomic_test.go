package httpapi

import (
	"context"
	"encoding/json"
	"os"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/redis/go-redis/v9"
)

func TestCustomerOTPAtomicConsumption(t *testing.T) {
	addr := os.Getenv("OTP_TEST_REDIS")
	if addr == "" {
		t.Skip("requires isolated OTP_TEST_REDIS")
	}
	ctx := context.Background()
	client := redis.NewClient(&redis.Options{Addr: addr})
	defer client.Close()
	key := "test:otp:" + t.Name()
	defer client.Del(ctx, key)
	record, _ := json.Marshal(otpRecord{CustomerID: "customer", CompanyID: "company", CodeHash: otpHash("123456")})
	seed := func(ttl time.Duration) {
		t.Helper()
		if err := client.Set(ctx, key, record, ttl).Err(); err != nil {
			t.Fatal(err)
		}
	}
	consume := func(code string) string {
		result, err := consumeCustomerOTP.Run(ctx, client, []string{key}, otpHash(code)).Text()
		if err != nil {
			t.Error(err)
		}
		return result
	}
	seed(time.Minute)
	var successes atomic.Int32
	var group sync.WaitGroup
	for i := 0; i < 20; i++ {
		group.Add(1)
		go func() {
			defer group.Done()
			if consume("123456") != "" {
				successes.Add(1)
			}
		}()
	}
	group.Wait()
	if successes.Load() != 1 {
		t.Fatalf("consumed %d times", successes.Load())
	}
	seed(time.Minute)
	for i := 0; i < 5; i++ {
		if consume("wrong") != "" {
			t.Fatal("wrong code accepted")
		}
	}
	if consume("123456") != "" {
		t.Fatal("attempt limit bypassed")
	}
	seed(20 * time.Millisecond)
	time.Sleep(40 * time.Millisecond)
	if consume("123456") != "" {
		t.Fatal("expired code accepted")
	}
	seed(time.Minute)
	consume("wrong")
	if ttl := client.TTL(ctx, key).Val(); ttl <= 0 || ttl > time.Minute {
		t.Fatalf("expiry lost: %s", ttl)
	}
}
