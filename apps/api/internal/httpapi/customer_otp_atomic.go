package httpapi

import "github.com/redis/go-redis/v9"

// Consume codes and count failed attempts atomically, preserving their expiry.
var consumeCustomerOTP = redis.NewScript(`
local raw = redis.call('GET', KEYS[1])
if not raw then return '' end
local record = cjson.decode(raw)
if record.codeHash ~= ARGV[1] then
  record.attempts = (record.attempts or 0) + 1
  if record.attempts >= 5 then
    redis.call('DEL', KEYS[1])
  else
    redis.call('SET', KEYS[1], cjson.encode(record), 'KEEPTTL')
  end
  return ''
end
redis.call('DEL', KEYS[1])
return raw
`)
