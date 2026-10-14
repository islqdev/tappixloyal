# Tappix authorization review

Only the supplied source snapshot is in scope. This is a bounded code review,
not permission to attack live hosts. Do not contact localhost services, LAN,
public domains, integrations, Telegram or email. No load testing, persistence,
credential harvesting or data deletion. Do not inspect files outside the target.

Review auth/refresh/logout/reset and guest wallet access. Prioritize exploitable
tenant isolation failures, session revocation bypasses, token replay and role
escalation. Trace a concrete request and identify exact source lines. Distinguish
confirmed findings from hypotheses and missing context. Tests may use mocked
dependencies only. Do not edit source; report a minimal suggested fix separately.

Use one focused agent where possible to conserve budget; avoid broad discovery.
If required context is absent, report the limitation rather than guessing.
Never include secrets or personal data in a report. An incomplete/budget-stopped
review is not a security pass. Existing tests do not prove absence of bugs.
