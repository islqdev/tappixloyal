package httpapi

import "net/http"

// Reject excess work instead of queueing unbounded goroutines and DB waiters.
func requestCapacity(maximum int, next http.Handler) http.Handler {
	slots := make(chan struct{}, maximum)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		select {
		case slots <- struct{}{}:
			defer func() { <-slots }()
		default:
			trafficCapacityRejected.Add(1)
			w.Header().Set("Retry-After", "5")
			fail(w, http.StatusServiceUnavailable, "SERVER_BUSY", "Сервис занят. Попробуйте позже")
			return
		}
		if r.ContentLength > 10<<20 {
			fail(w, http.StatusRequestEntityTooLarge, "REQUEST_TOO_LARGE", "Слишком большой запрос")
			return
		}
		r.Body = http.MaxBytesReader(w, r.Body, 10<<20)
		next.ServeHTTP(w, r)
	})
}
