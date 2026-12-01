---
"omnesis": patch
---

`omnesis sql` queries now have a time limit. A query reaching it is stopped and answers 504 with advice on narrowing it, instead of running on for as long as it takes. The limit is the new `gateway.sql.timeout` setting, 15 seconds by default and held between 1 and 60 seconds; the `OMNESIS_SQL_TIMEOUT_MS` environment variable, in milliseconds, takes precedence over it. It applies to analytics queries and to `--db sqlite` queries of the document database, which now run on threads of their own, so stopping one never ends another read. `omnesis sql` waits 65 seconds for an answer by default; `--timeout <seconds>` changes that wait.
