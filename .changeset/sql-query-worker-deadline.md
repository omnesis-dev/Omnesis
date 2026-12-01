---
"omnesis": patch
---

`omnesis sql --db sqlite` queries of the document database now run on threads of their own with a time limit, so a long scan no longer holds a read worker the rest of the gateway shares. A query reaching the limit is stopped and answers 504 with advice on narrowing it. The limit is the new `gateway.sql.timeout` setting, 15 seconds by default and held between 1 and 60 seconds; the `OMNESIS_SQL_TIMEOUT_MS` environment variable, in milliseconds, takes precedence over it. Analytics queries, including those sources make, are unchanged. `omnesis sql` waits 65 seconds for an answer by default; `--timeout <seconds>` changes that wait.
